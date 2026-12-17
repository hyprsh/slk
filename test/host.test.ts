import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { version } from "../package.json";
import { runHost, startHost } from "./host.ts";

// In a hook, so that a host that never listens fails the run after the hook's timeout.
let host: Awaited<ReturnType<typeof startHost>>;
beforeAll(async () => {
  // Without the keys of whoever runs the tests: this host has no provider that can sign in.
  host = await startHost({ env: { ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" } });
});
afterAll(() => host?.stop());

const mode = (path: string) => statSync(path).mode & 0o777;
const cookieName = (token: string) => `slk_${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
/** The headers of a signed-in browser. */
const signedIn = () => ({ Cookie: `${cookieName(host.token)}=${host.token}` });
/** What a host without projects answers a hello with. */
const lists = { type: "lists", projects: [], threads: [] };
/** The headers of a browser that asks for a WebSocket. */
const upgrade = {
  Connection: "Upgrade",
  Upgrade: "websocket",
  "Sec-WebSocket-Version": "13",
  "Sec-WebSocket-Key": "c2xrc2xrc2xrc2xrc2xrcw==",
};
const signIn = (token: string, headers: Record<string, string> = {}) =>
  ask("/api/signin", { method: "POST", body: JSON.stringify({ token }), headers });

/**
 * Asks the host, and checks what holds for every answer: it carries the token nowhere but in the sign-in cookie, and
 * it has no CORS headers. The body arrives as the host sent it; without `Accept-Encoding`, uncompressed.
 */
async function ask(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const response = await fetch(`${host.url}${path}`, {
    ...init,
    headers: { "Accept-Encoding": "identity", ...init.headers },
    decompress: false,
  });
  const body = Buffer.from(await response.arrayBuffer());
  expect(body.toString()).not.toContain(host.token);
  // Only a sign-in answers 204.
  if (response.status !== 204) expect(response.headers.getSetCookie()).toEqual([]);
  for (const [name, value] of response.headers) {
    expect(name).not.toStartWith("access-control-");
    if (name !== "set-cookie") expect(value).not.toContain(host.token);
  }
  return { status: response.status, headers: response.headers, body };
}

/**
 * Opens the WebSocket, says hello and returns what the host says after its models and its settings, which come first,
 * or fails when the host refuses the socket.
 */
function firstMessage(headers: Record<string, string>) {
  return new Promise<unknown>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${host.port}/api/ws`, { headers });
    socket.onopen = () => socket.send(JSON.stringify({ type: "hello", build: host.build }));
    let before = 0;
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (before === 0) {
        // A provider without a key offers no model.
        expect(message).toEqual({ type: "models", models: [] });
        before += 1;
        return;
      }
      if (before === 1) {
        expect(message).toMatchObject({ type: "settings", settings: { defaultModel: null } });
        before += 1;
        return;
      }
      resolve(message);
      socket.close();
    };
    socket.onclose = () => reject(new Error("the host refused the WebSocket"));
  });
}

test("--version prints the version and creates nothing", async () => {
  expect(await runHost("--version")).toEqual({ exitCode: 0, stdout: `${version}\n`, wrote: [] });
});

test("keeps the token in SLK_HOME, in the tests a temp folder, readable by the owner alone", () => {
  expect(host.home).toStartWith(tmpdir());
  expect(mode(host.home)).toBe(0o700);
  expect(mode(join(host.home, "token"))).toBe(0o600);
  expect(readFileSync(join(host.home, "token"), "utf8")).toBe(host.token);
  // 256 bits in URL-safe base64.
  expect(host.token).toMatch(/^[\w-]{43}$/);
  expect(existsSync(join(host.folder, ".slk"))).toBe(false);
});

test("without SLK_HOME the data folder is ~/.slk", async () => {
  // The helper makes the host's home a temp folder.
  await using other = await startHost({ env: { SLK_HOME: "" } });
  const home = join(other.folder, ".slk");
  expect(mode(home)).toBe(0o700);
  expect(readFileSync(join(home, "token"), "utf8")).toBe(other.token);
  expect(existsSync(other.home)).toBe(false);
});

test("the token survives a restart, and the host prints its address, then what it did, without the token", async () => {
  await using first = await startHost();
  expect(first.token).not.toBe(host.token);
  await first.stop({ keep: true });
  await using second = await startHost({ folder: first.folder });
  expect(second.token).toBe(first.token);
  const { status } = await fetch(`${second.url}/api/signin`, { method: "POST", body: `{"token":"${second.token}"}` });
  expect(status).toBe(204);
  await fetch(`${second.url}/api/signin`, { method: "POST", body: "no JSON" });
  await fetch(`${second.url}/api/session`);
  // Its output is no terminal: the link is in the data folder, readable by the owner alone.
  expect(mode(join(second.home, "link"))).toBe(0o600);
  expect(readFileSync(join(second.home, "link"), "utf8")).toBe(`${second.url}/#token=${second.token}\n`);
  const { stdout, ...rest } = await second.stop();
  expect(stdout.replaceAll(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /gm, "")).toBe(
    [
      `slk listening on ${second.url}/`,
      `slk: started ${version} at ${second.url}/`,
      "slk: refused: POST /api/signin, wrong token",
      "slk: stops: SIGTERM\n",
    ].join("\n"),
  );
  expect(rest).toEqual({ stderr: "", exitCode: 0 });
});

test("signs in with the token and answers with the cookie, Secure when it came over HTTPS", async () => {
  const { status, headers, body } = await signIn(host.token);
  expect(status).toBe(204);
  expect(body.length).toBe(0);
  expect(headers.getSetCookie()).toEqual([
    `${cookieName(host.token)}=${host.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
  ]);

  // Over HTTPS, through a proxy that says so as Tailscale serve does, the cookie is Secure.
  const proxied = await signIn(host.token, { "X-Forwarded-Proto": "https" });
  expect(proxied.headers.getSetCookie()).toEqual([
    `${cookieName(host.token)}=${host.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000; Secure`,
  ]);
  const plain = await signIn(host.token, { "X-Forwarded-Proto": "http" });
  expect(plain.headers.getSetCookie()).toEqual(headers.getSetCookie());

  const session = await ask("/api/session", { headers: signedIn() });
  expect(session.status).toBe(200);
  expect(session.headers.get("content-type")).toStartWith("application/json");
  expect(JSON.parse(session.body.toString())).toEqual({ version });
});

test("refuses a wrong token", async () => {
  const wrong = [
    signIn("wrong"),
    signIn(""),
    signIn(`${host.token.slice(0, -1)}${host.token.endsWith("A") ? "B" : "A"}`),
    signIn(`${host.token}A`),
    ask("/api/signin", { method: "POST", body: JSON.stringify({ token: 1 }) }),
    ask("/api/signin", { method: "POST", body: "null" }),
    ask("/api/signin", { method: "POST", body: "no JSON" }),
    ask("/api/signin", { method: "POST" }),
  ];
  for (const { status } of await Promise.all(wrong)) expect(status).toBe(401);
  // Nothing takes a large body, and nobody has to sign in to send one.
  const large = JSON.stringify({ token: host.token, more: "slk".repeat(1_000_000) });
  expect((await ask("/api/signin", { method: "POST", body: large })).status).toBe(413);
});

test("answers 401 under /api/ without the token", async () => {
  const name = cookieName(host.token);
  const requests = [
    ask("/api/session"),
    ask("/api/session", { headers: { Cookie: `${name}=wrong` } }),
    ask("/api/session", { headers: { Cookie: `${name}=` } }),
    ask("/api/session", { headers: { Cookie: `slk_token=${host.token}` } }),
    ask("/api/session", { headers: { Cookie: "a b; =; %" } }),
    ask("/api/session", { headers: { Authorization: "Bearer wrong" } }),
    ask("/api/session", { headers: { Authorization: host.token } }),
    ask("/api/ws", { headers: upgrade }),
    ask("/api/ws"),
    ask("/api/unknown"),
    ask("/api/signin", { headers: {} }),
    ask("/api/signin/more", { method: "POST", body: JSON.stringify({ token: host.token }) }),
  ];
  for (const { status } of await Promise.all(requests)) expect(status).toBe(401);
});

test("takes the token as a Bearer too", async () => {
  const { status, body } = await ask("/api/session", { headers: { Authorization: `Bearer ${host.token}` } });
  expect(status).toBe(200);
  expect(JSON.parse(body.toString())).toEqual({ version });
});

test("the WebSocket answers the hello of a signed-in client with the lists", async () => {
  expect(await firstMessage(signedIn())).toEqual(lists);
  expect(await firstMessage({ Authorization: `Bearer ${host.token}` })).toEqual(lists);
  await expect(firstMessage({})).rejects.toThrow("refused");
  // Signed in, but not asking for a WebSocket.
  expect((await ask("/api/ws", { headers: signedIn() })).status).toBe(400);
});

test("refuses a request from another origin that changes state or opens a WebSocket", async () => {
  for (const Origin of ["http://evil.example", `http://evil.example:${host.port}`, "http://127.0.0.1", "null", ""]) {
    expect((await signIn(host.token, { Origin })).status).toBe(403);
    expect((await ask("/api/ws", { headers: { ...signedIn(), ...upgrade, Origin } })).status).toBe(403);
    expect((await ask("/", { method: "POST", headers: { Origin } })).status).toBe(403);
    await expect(firstMessage({ ...signedIn(), Origin })).rejects.toThrow("refused");
  }
  // A proxy's name does not make every origin its own.
  const proxied = { Origin: "http://evil.example", "X-Forwarded-Host": "slk.example.ts.net" };
  expect((await signIn(host.token, proxied)).status).toBe(403);
  // Reading is not refused, and is of no use to the other origin's page: no header lets it see the answer.
  expect((await ask("/api/session", { headers: { ...signedIn(), Origin: "http://evil.example" } })).status).toBe(200);
});

test("allows its own origin, by Host or by the X-Forwarded-Host of a proxy", async () => {
  const own = { Origin: host.url };
  const proxied = { Origin: "https://slk.example.ts.net", "X-Forwarded-Host": "slk.example.ts.net" };
  for (const headers of [own, proxied]) {
    expect((await signIn(host.token, headers)).status).toBe(204);
    expect(await firstMessage({ ...signedIn(), ...headers })).toEqual(lists);
  }
});

test("serves the client without the token: the page uncached, its hashed files cached for good", async () => {
  const page = await ask("/");
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toStartWith("text/html");
  expect(page.headers.get("cache-control")).toBe("no-cache");
  const html = page.body.toString();
  expect(html).toContain("<title>slk</title>");
  expect((await ask("/index.html")).body).toEqual(page.body);

  const types = new Map<string, string | null>();
  // The files of the app on the Home Screen are at the root, under fixed names (the next test).
  for (const [, path] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
    expect(path).toMatch(/^\/assets\/.*-[a-z0-9]{8}\.(js|css)$/);
    const file = await ask(path!);
    expect(file.status).toBe(200);
    expect(file.body.length).toBeGreaterThan(0);
    expect(file.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    types.set(path!.replace(/.*\./, ""), file.headers.get("content-type"));
  }
  expect(types.get("js")).toStartWith("text/javascript");
  expect(types.get("css")).toStartWith("text/css");
  expect(types.has("woff2")).toBe(false);
});

test("serves the manifest and the icons of the app on the Home Screen, which the page names", async () => {
  const html = (await ask("/")).body.toString();
  /** The width and height of a PNG file, from its header. */
  const size = (png: Buffer) => {
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    return [png.readUInt32BE(16), png.readUInt32BE(20)];
  };
  for (const [link, path] of [
    ['rel="manifest"', "/manifest.webmanifest"],
    ['rel="icon"', "/favicon.ico"],
    ['rel="icon"', "/favicon.svg"],
  ])
    expect(html).toContain(`<link ${link} href="${path}"`);
  // iOS is the native app: no icon of its Home Screen.
  expect(html).not.toContain("apple-touch-icon");

  const answer = await ask("/manifest.webmanifest");
  expect(answer.status).toBe(200);
  expect(answer.headers.get("content-type")).toBe("application/manifest+json");
  const manifest = JSON.parse(answer.body.toString());
  expect(manifest).toMatchObject({ name: "slk", short_name: "slk", start_url: "/", scope: "/", display: "standalone" });
  expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/);
  expect(manifest.background_color).toBe(manifest.theme_color);
  expect(
    manifest.icons.map((icon: { purpose?: string; sizes: string }) => `${icon.sizes} ${icon.purpose ?? "any"}`),
  ).toEqual(["192x192 any", "512x512 any", "512x512 maskable"]);
  const icons = manifest.icons.map((icon: { src: string; sizes: string }) => [icon.src, Number.parseInt(icon.sizes)]);
  for (const [path, side] of icons) {
    const icon = await ask(path);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
    expect(size(icon.body)).toEqual([side, side]);
    // Small: they are embedded in the executable.
    expect(icon.body.length).toBeLessThan(20_000);
  }

  // An ICO file that holds one PNG of 32 px, and the logo as SVG.
  const ico = await ask("/favicon.ico");
  expect(ico.headers.get("content-type")).toBe("image/x-icon");
  expect([ico.body.readUInt16LE(2), ico.body.readUInt16LE(4), ico.body[6], ico.body[7]]).toEqual([1, 1, 32, 32]);
  expect(size(ico.body.subarray(ico.body.readUInt32LE(18)))).toEqual([32, 32]);
  const svg = await ask("/favicon.svg");
  expect(svg.headers.get("content-type")).toBe("image/svg+xml");
  expect(svg.body.toString()).toStartWith("<svg ");
});

test("serves the client compressed to a browser that accepts brotli, where the build made a copy", async () => {
  const html = (await ask("/")).body.toString();
  for (const path of ["/", ...html.matchAll(/(?:src|href)="([^"]+)"/g).map((match) => match[1]!)]) {
    const plain = await ask(path);
    expect(plain.headers.get("content-encoding")).toBeNull();
    const file = await ask(path, { headers: { "Accept-Encoding": "gzip, deflate, br, zstd" } });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe(plain.headers.get("content-type"));
    expect(file.headers.get("cache-control")).toBe(plain.headers.get("cache-control"));
    // The build makes a copy of a text file of 1 KB or more. A picture is compressed as it is.
    if (plain.body.length < 1024 || /\.(png|ico)$/.test(path)) {
      expect(file.headers.get("content-encoding")).toBeNull();
      expect(file.body).toEqual(plain.body);
      continue;
    }
    expect(file.headers.get("content-encoding")).toBe("br");
    expect(file.body.length).toBeLessThan(plain.body.length);
    expect(brotliDecompressSync(file.body)).toEqual(plain.body);
    // A cache must keep the two apart.
    expect(file.headers.get("vary")).toBe("Accept-Encoding");
    expect(plain.headers.get("vary")).toBe("Accept-Encoding");
    // The copy is not a file of its own.
    expect((await ask(`${path}.br`)).status).toBe(404);
  }
});

test("answers a path that is not a file with the page, and an unknown file or API path with 404", async () => {
  const page = await ask("/");
  for (const path of ["/threads/42", "/nope", "/v1.2/thread", "/api"]) {
    const route = await ask(path);
    expect(route.status).toBe(200);
    expect(route.headers.get("cache-control")).toBe("no-cache");
    expect(route.body).toEqual(page.body);
  }
  for (const path of ["/nope.js", "/assets/nope.css", "/index.html/nope.js"]) {
    expect((await ask(path)).status).toBe(404);
  }
  expect((await ask("/api/unknown", { headers: signedIn() })).status).toBe(404);
  expect((await ask("/api/signin", { headers: signedIn() })).status).toBe(404);
  expect((await ask("/", { method: "POST" })).status).toBe(404);
});

test("answers a request whose Host is not a name", async () => {
  expect((await ask("/", { headers: { Host: "a b<>" } })).status).toBe(200);
  expect((await ask("/api/session", { headers: { Host: "", ...signedIn() } })).status).toBe(200);
  expect((await signIn(host.token, { Host: "", Origin: "http://" })).status).toBe(403);
});

const lan = Object.values(networkInterfaces())
  .flat()
  .find((address) => address?.family === "IPv4" && !address.internal)?.address;
test.skipIf(!lan)("is not reachable on a non-loopback address", async () => {
  const connect = (hostname: string) => Bun.connect({ hostname, port: host.port, socket: { data() {} } });
  (await connect("127.0.0.1")).end();
  await expect(connect(lan!)).rejects.toMatchObject({ code: "ECONNREFUSED" });
});
