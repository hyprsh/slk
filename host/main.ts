// The slk host, the one executable. `slk --version` prints the version; anything else serves the client and the API
// on 127.0.0.1, at SLK_PORT, and writes the link that signs a browser in to `link` in the data folder. It prints the
// link in a terminal, and the address alone anywhere else, such as the log of the service.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
// The bundler puts the version into the executable; from source it is read from the file.
import { version } from "../package.json";
import { readClient } from "./client.ts";
import type { Session, SignIn } from "./contract.ts";
import { openEngine } from "./engine.ts";
import { log, logRefused, logThreads } from "./log.ts";
import { createProviders } from "./providers.ts";
import { createPush } from "./push.ts";
import { keepAwake, keepLog, lockHome } from "./service.ts";
import { bodyOf, createTransport, mostUpload } from "./transport.ts";

if (process.argv[2] === "--version") console.log(version);
else await serve();

/** Returns the token that signs a client in, which is made on the first start and kept in the data folder. */
function readToken(home: string): string {
  const path = join(home, "token");
  if (!existsSync(path)) {
    // With node:fs, because Bun.write ignores `mode`. 256 bits, in URL-safe base64.
    writeFileSync(path, randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" });
  }
  const token = readFileSync(path, "utf8");
  if (!/^[\w-]{43,}$/.test(token)) throw new Error(`${path} does not hold a token. Remove it to get a new one.`);
  return token;
}

async function serve() {
  // Everything slk writes is in this folder, which only its owner can read.
  const home = process.env.SLK_HOME || join(homedir(), ".slk");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // The log first, so that a service that keeps starting beside a host of its folder keeps it bounded too. Then, before
  // anything of the folder is read or written, the lock: a second host of it ends here.
  keepLog(home);
  const locked = lockHome(home);
  const token = readToken(home);
  const tokenBytes = Buffer.from(token);
  // Cookies are shared by all ports of a host name, and another program on this one may keep a token in a cookie too.
  // The name is of this token, so the two cannot overwrite each other.
  const cookie = `slk_${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
  // The built client. dist/slk embeds dist/embed inside /$bunfs/; from source it reads dist/web
  // (never an accidental leftover dist/embed on disk).
  const embedded = import.meta.dir.startsWith("/$bunfs/") ? join(import.meta.dir, "../dist/embed") : undefined;
  const client = readClient(embedded && existsSync(embedded) ? embedded : join(import.meta.dir, "../dist/web"));
  // SLK_TEST_PUSH, under SLK_TEST alone, names the origins of the tests' push services, which are not on the list of
  // those the host sends to: a comma between two.
  const testPush = (process.env.SLK_TEST && process.env.SLK_TEST_PUSH) || "";
  // SLK_TEST_APNS, under SLK_TEST alone, names the tests' APNs in place of Apple's: production's, a comma, the sandbox's.
  const testApns = (process.env.SLK_TEST && process.env.SLK_TEST_APNS) || "";
  // SLK_TEST_LIVE, under SLK_TEST alone, is how long a thread works before it has a Live Activity and how long an
  // update of one waits for the next, as `<begins>,<every>` in milliseconds.
  const [begins, every] = ((process.env.SLK_TEST && process.env.SLK_TEST_LIVE) || "").split(",").map(Number);
  // SLK_TEST is the address of the tests' provider, whose models are `scripted`, `title` and `thinking`, which takes
  // an effort; `title` takes no pictures, and with SLK_TEST_TITLE it is the cheapest, which writes the titles. SLK_TEST_ORIGINS is the address
  // of the tests' stand-in for the sites of the real providers and their sign-ins: every HTTPS request goes there.
  const test = process.env.SLK_TEST;
  const providers = createProviders(
    home,
    test
      ? {
          endpoints: [
            {
              provider: "fake",
              url: test,
              models: ["scripted", "title", "thinking"],
              thinking: ["thinking"],
              textOnly: ["title"],
              cheap: process.env.SLK_TEST_TITLE ? ["title"] : [],
            },
          ],
          origins: process.env.SLK_TEST_ORIGINS,
        }
      : {},
  );
  providers.load();
  const transport = createTransport(
    client.build,
    createPush(
      home,
      testPush ? testPush.split(",") : [],
      testApns ? testApns.split(",") : [],
      begins && every ? { begins, every } : undefined,
    ),
    providers,
  );

  /** Whether `candidate` is the token, in a time that does not depend on where the two differ. */
  function isToken(candidate: string | null | undefined): boolean {
    const given = Buffer.from(candidate ?? "");
    return given.length === tokenBytes.length && timingSafeEqual(given, tokenBytes);
  }

  /** Whether the request carries the token: in the cookie of a signed-in browser, or as a Bearer for scripts. */
  function signedIn(request: Request): boolean {
    const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    return isToken(bearer) || isToken(new Bun.CookieMap(request.headers.get("cookie") ?? "").get(cookie));
  }

  /**
   * Whether a browser sent the request for a page of another origin: it names an `Origin` that is neither the `Host`
   * the request asks for nor the `X-Forwarded-Host` of a reverse proxy, which may rewrite `Host`. A page can set none
   * of the three: the browser sets `Origin` and `Host`, and lets a page add a header like `X-Forwarded-Host` to a
   * request for another origin only after a CORS preflight, which this host never grants.
   */
  function crossOrigin(request: Request): boolean {
    const origin = request.headers.get("origin");
    if (origin === null) return false;
    // Not `new URL(origin).host`: the ahead-of-time compiler reports it as a slow path.
    const from = /^https?:\/\/(.+)$/.exec(origin)?.[1];
    return !from || ![request.headers.get("host"), request.headers.get("x-forwarded-host")].includes(from);
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(process.env.SLK_PORT ?? 7718),
    // A file for a prompt, and a little more for the address. Bun answers 413 above. The sign-in
    // reads its body before anyone is signed in, and at most 64 KB of it.
    maxRequestBodySize: mostUpload + 64 * 1024,
    // The trust boundary. The client's files hold no secrets and need no token; everything under /api/ needs it.
    //
    // A page of another origin can make the browser send requests here, and the browser adds the cookie when that
    // origin is of the same site: another port of this host name, or another machine of the owner's private network.
    // So a request that changes state, and any WebSocket upgrade, is refused when it comes from another origin. Such a
    // page can still send a GET, which changes nothing, and cannot read the answer: no answer has CORS headers.
    //
    // DNS rebinding gets past that check and no further. A hostile name that resolves to this host makes the hostile
    // page same-origin: `Origin` and `Host` agree, and no `Host` is refused, because slk cannot know the names its
    // owner reaches it by. But the browser keeps the cookie for the name the owner signed in at and does not send it
    // to the hostile name, so the page gets the client's files and 401, as anyone without the token.
    async fetch(request, server) {
      // With a base, because the URL of a request without a usable `Host` is the path alone.
      const path = new URL(request.url, "http://localhost").pathname;
      const reads = request.method === "GET" || request.method === "HEAD";
      if ((!reads || request.headers.has("upgrade")) && crossOrigin(request)) {
        if (path === "/api/ws") logRefused("GET /api/ws", "from another origin");
        return new Response("Cross-origin request refused", { status: 403 });
      }
      if (!path.startsWith("/api/")) {
        const file = reads && client.answer(path, request.headers.get("accept-encoding"));
        return file || new Response("Not found", { status: 404 });
      }

      const route = `${request.method} ${path}`;
      if (route === "POST /api/signin") {
        const bytes = await bodyOf(request, 64 * 1024);
        if (!bytes) return new Response("Too large", { status: 413 });
        let body: Partial<SignIn> | null = null;
        try {
          body = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          // Not JSON: no token.
        }
        if (typeof body?.token !== "string" || !isToken(body.token)) {
          logRefused(route, "wrong token");
          return new Response("Wrong token", { status: 401 });
        }
        // `Secure` when the browser reached slk over HTTPS, through a proxy that says so: Tailscale serve sets
        // `X-Forwarded-Proto` on every request it forwards. Not on plain http://127.0.0.1, where it would not be kept.
        const secure = request.headers.get("x-forwarded-proto") === "https" ? "; Secure" : "";
        return new Response(null, {
          status: 204,
          headers: {
            "Set-Cookie": `${cookie}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`,
          },
        });
      }
      if (!signedIn(request)) {
        // Those of a client and of the iOS app. The page itself asks for its session first, also when it has none.
        if (["GET /api/ws", "POST /api/live", "POST /api/answer"].includes(route)) logRefused(route, "not signed in");
        return new Response("Not signed in", { status: 401 });
      }
      if (route === "GET /api/session") return Response.json({ version } satisfies Session);
      if (route === "GET /api/ws") {
        // Not before the engine is open, which is a moment after the port is taken.
        await transport.ready;
        if (server.upgrade(request)) return;
        return new Response("Expected a WebSocket", { status: 400 });
      }
      return transport.files(request, route);
    },
    websocket: transport.websocket,
  });

  // After the port is taken, so that a second host on this port ends before it opens the database. For the tests,
  // SLK_TEST_COMMAND_LIMITS is how long a command may run, as `<usual>,<most>` in seconds, SLK_TEST_RETRY_MS how long
  // the first retry of a model's request waits, and SLK_TEST_IMAGE_DELAY_MS how long the image worker waits before it
  // prepares a picture.
  const [usual, most] = ((test && process.env.SLK_TEST_COMMAND_LIMITS) || "").split(",").map(Number);
  const retry = Number((test && process.env.SLK_TEST_RETRY_MS) || Number.NaN);
  const imageDelay = Number((test && process.env.SLK_TEST_IMAGE_DELAY_MS) || 0);
  // SLK_TEST_LOOP, for `bun run measure` (scripts/measure.ts), names a file to which SIGUSR2 writes the event loop's
  // delays since the last SIGUSR2, as JSON: by how many milliseconds each firing of a 1 ms timer was late.
  const loop = test && process.env.SLK_TEST_LOOP;
  if (loop) {
    let delays: number[] = [];
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      delays.push(now - last - 1);
      last = now;
    }, 1);
    process.on("SIGUSR2", () => {
      writeFileSync(`${loop}.new`, JSON.stringify(delays));
      renameSync(`${loop}.new`, loop);
      // The next delay is counted from here, without the time this took.
      delays = [];
      last = performance.now();
    });
  }
  const engine = await openEngine({
    home,
    providers,
    commandLimits: usual && most ? { usual, most } : undefined,
    retryDelayMs: Number.isNaN(retry) ? undefined : retry,
    imageDelayMs: imageDelay,
  });
  transport.start(engine);
  const awake = keepAwake(engine);
  // SIGTERM is how launchd stops the service. Closing the engine stops the work and kills the process group of every
  // command that runs, and the work goes on at the next start.
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      log(`stops: ${signal}`);
      void (async () => {
        awake();
        const written = providers.close();
        await engine.close();
        // A token that a request refreshed meanwhile is written before the host ends.
        await written;
        process.exit(0);
      })();
    });
  }
  // The link holds the token, so it goes to a file only its owner can read, and to the screen of a terminal, never to
  // a log: the service's install reads it from the file.
  const link = `${server.url}#token=${token}`;
  // Written whole and renamed: the file is new, `0600`, whatever was there, and no one reads half of it.
  writeFileSync(join(home, "link.new"), `${link}\n`, { mode: 0o600 });
  renameSync(join(home, "link.new"), join(home, "link"));
  locked(server.url.href);
  console.log(`slk listening on ${process.stdout.isTTY ? link : server.url}`);
  log(`started ${version} at ${server.url}`);
  logThreads(engine);
}
