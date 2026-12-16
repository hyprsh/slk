// `bun run dev`: the client with hot reloading, on a host that runs from source.
//
// The host is started here, on a port of its own and with a data folder of its own (.dev, so that it cannot open the
// data of an slk that is in use), and starts again when one of its files changes. It needs a built client to start
// (`bun run build`), which it is never asked for. This server has the page, which Bun bundles as it is asked for it,
// and passes everything under /api/ on to the host as a reverse proxy does: with the browser's `Origin`, and its
// `Host` as `X-Forwarded-Host`. So the host's checks are the ones it always makes.
//
// The React Compiler is not part of this: Bun has no setting that turns it on for its development server.
import { readFileSync, watch } from "node:fs";
import { resolve } from "node:path";
import page from "../web/index.html";
import { styles } from "./styles.ts";

const root = resolve(import.meta.dir, "..");
const port = 7720;
const host = "127.0.0.1:7719";

const slk = Bun.spawn([process.execPath, "--watch", "--no-clear-screen", "host/main.ts"], {
  cwd: root,
  env: { ...process.env, SLK_PORT: host.split(":")[1], SLK_HOME: resolve(root, ".dev") },
  stdout: "pipe",
  stderr: "inherit",
});
process.on("exit", () => slk.kill());
// The host prints its address, and writes the link that signs a browser in to its data folder: its output is no
// terminal. The same link to this server does the same, printed in a terminal alone.
void (async () => {
  for await (const text of slk.stdout.pipeThrough(new TextDecoderStream())) {
    const link = () => readFileSync(resolve(root, ".dev/link"), "utf8").trim();
    const shown = process.stdout.isTTY
      ? text.replace(`slk listening on http://${host}/`, () => `slk listening on ${link()}`)
      : text;
    process.stdout.write(shown.replace(`http://${host}/`, `http://127.0.0.1:${port}/`));
  }
  process.exit(1);
})();

/** Passes a request on to the host, and for a WebSocket connects one to the host and the two to each other. */
async function forward(request: Request, server: Bun.Server<WebSocket>) {
  const { pathname, search } = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-host", headers.get("host") ?? "");
  if (!headers.has("upgrade")) {
    return fetch(`http://${host}${pathname}${search}`, { method: request.method, headers, body: request.body });
  }
  // The host's socket first: it refuses one without the cookie, and then this one is refused too.
  const upstream = new WebSocket(`ws://${host}${pathname}`, {
    headers: {
      cookie: headers.get("cookie") ?? "",
      origin: headers.get("origin") ?? "",
      "x-forwarded-host": headers.get("x-forwarded-host")!,
    },
  });
  const opened = await new Promise<boolean>((done) => {
    upstream.onopen = () => done(true);
    upstream.onclose = () => done(false);
  });
  if (opened && server.upgrade(request, { data: upstream })) return;
  upstream.close();
  return new Response("The host refused the WebSocket", { status: 502 });
}

// The style sheet is not Bun's (scripts/styles.ts), so the page gets a link to it here, as a build gives it one. It is
// compiled when it is asked for, and the page asks again whenever a file of the client changed: a script in the page
// listens for that.
const changes = new Set<ReadableStreamDefaultController>();
watch(resolve(root, "web"), { recursive: true }, () => {
  for (const change of changes) change.enqueue("data: changed\n\n");
});
const extras = `<link rel="stylesheet" href="/styles.css" /><script>
  new EventSource("/changes").onmessage = () => {
    document.querySelector('link[href^="/styles.css"]').href = "/styles.css?" + Date.now();
  };
</script>`;

const server: Bun.Server<WebSocket> = Bun.serve({
  hostname: "127.0.0.1",
  port,
  // The stream of changes is quiet between two changes.
  idleTimeout: 0,
  development: true,
  routes: {
    "/api/*": forward,
    "/styles.css": async () => {
      const sheet = await styles({ minify: false });
      return new Response(sheet.css, { headers: { "Content-Type": "text/css" } });
    },
    "/changes": () => {
      let stream: ReadableStreamDefaultController;
      return new Response(
        new ReadableStream({
          start(controller) {
            changes.add((stream = controller));
          },
          cancel: () => void changes.delete(stream),
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
    // The service worker (web/sw.ts), built when it is asked for, as the build makes it.
    "/sw.js": async () => {
      const [worker] = (await Bun.build({ entrypoints: [resolve(root, "web/sw.ts")] })).outputs;
      return new Response(worker, { headers: { "Content-Type": "text/javascript", "Cache-Control": "no-cache" } });
    },
    "/bundled": page,
    // Every other path is a route of the client: the page as Bun bundles it, with the style sheet, and with the build
    // of the client that the host has, which the host asks every client for.
    "/*": async () => {
      const [bundled, built] = await Promise.all([fetch(new URL("/bundled", server.url)), fetch(`http://${host}/`)]);
      const build = /<meta name="slk-build" content="[^"]*" \/>/.exec(await built.text())![0];
      const html = (await bundled.text())
        .replace(/<meta name="slk-build"[^>]*>/, build)
        .replace("</head>", `${extras}</head>`);
      return new Response(html, { headers: { "Content-Type": "text/html" } });
    },
  },
  websocket: {
    // A message that cannot be sent on closes the socket, and the client connects again and catches up.
    closeOnBackpressureLimit: true,
    open(socket) {
      socket.data.onmessage = (event) => socket.send(event.data);
      socket.data.onclose = () => socket.close();
    },
    message: (socket, message) => socket.data.send(message),
    close: (socket) => socket.data.close(),
  },
});
