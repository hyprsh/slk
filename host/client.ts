// The embedded client: the files of the built client, read lazily on demand so idle hosts keep only index.html in RAM
// and dist/slk can embed pre-compressed `.br` assets without duplicate raw copies.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";

type ClientFile = {
  path: string;
  headers: Record<string, string>;
  hasRaw: boolean;
  hasBrotli: boolean;
  body: Buffer | undefined;
  brotli: Buffer | undefined;
};

/**
 * Indexes the built client in `web` without eagerly reading every asset into memory. `build` is read from index.html,
 * and `answer` serves GET requests with pre-compressed brotli when accepted, decompressing lazily if only `.br` exists.
 */
export function readClient(web: string) {
  const names = new Set(new Bun.Glob("**").scanSync(web));
  const files = new Map<string, ClientFile>();
  const embedded = web.startsWith("/$bunfs/");
  const register = (name: string) => {
    const key = `/${name}`;
    if (files.has(key)) return;
    const hasRaw = names.has(name);
    const hasBrotli = names.has(`${name}.br`);
    const path = join(web, name);
    // Inside the compiled executable (/$bunfs/), embedded assets are immutable so we read them lazily on first request,
    // keeping idle RSS low. On disk, read eagerly so the directory can be rebuilt or removed while running.
    const brotli = !embedded && hasBrotli ? readFileSync(`${path}.br`) : undefined;
    const body = !embedded && hasRaw ? readFileSync(path) : undefined;
    files.set(key, {
      path,
      headers: {
        "Content-Type": Bun.file(path).type,
        // The bundler names a file it may change `name-hash.ext`, and a new content is a new name. The page that names
        // these files is asked for again every time.
        "Cache-Control": /-[a-z0-9]{8}\.\w+$/.test(name) ? "public, max-age=31536000, immutable" : "no-cache",
        ...(hasBrotli && { Vary: "Accept-Encoding" }),
      },
      hasRaw,
      hasBrotli,
      body,
      brotli,
    });
  };
  for (const name of names) {
    register(name.endsWith(".br") ? name.slice(0, -3) : name);
  }

  const readBrotli = (file: ClientFile): Buffer | undefined => {
    if (!file.hasBrotli) return undefined;
    return (file.brotli ??= readFileSync(`${file.path}.br`));
  };
  const readBody = (file: ClientFile): Buffer => {
    if (file.body) return file.body;
    file.body = file.hasRaw ? readFileSync(file.path) : brotliDecompressSync(readBrotli(file)!);
    return file.body;
  };

  const page = files.get("/index.html");
  const build = page && /<meta name="slk-build" content="([^"]+)"/.exec(readBody(page).toString())?.[1];
  if (!build) throw new Error(`${web} has no index.html that names its build: run \`bun run build\``);

  const answer = (path: string, acceptEncoding: string | null): Response | undefined => {
    // A path without an extension is a route of the client, which gets the page.
    const file = files.get(path) ?? (/\.[^/]*$/.test(path) ? undefined : page);
    if (!file) return undefined;
    if (file.hasBrotli && /\bbr\b/.test(acceptEncoding ?? "")) {
      return new Response(readBrotli(file)!, { headers: { ...file.headers, "Content-Encoding": "br" } });
    }
    return new Response(readBody(file), { headers: file.headers });
  };
  return { build, answer };
}
