# Architecture

Living record of how slk is built, why it is built that way, and the budgets it must meet. Update this file in place when behavior or constraints change — git is the history.

Product behavior and edge cases are in [design/features.md](design/features.md); visual rules in [design/system.md](design/system.md).

## Vocabulary

| Word | Meaning |
| --- | --- |
| **Project** | A name plus one working folder. Two projects cannot share a folder. |
| **Thread** | One conversation with the agent. Every thread belongs to a project and starts in its folder. |
| **Inbox** | Threads that need you: **Needs you** (waiting on a question/permission, or failed) and **Unread** (finished and not opened). |
| **Prompt** | A message you send. In a thread it is a heading. |
| **Reply** | What the agent writes back. |
| **Follow-up** | A prompt sent while the agent works. Queued on the host. |
| **Reference** | A command, skill, file or thread named inside a prompt or reply. |
| **Host** | The slk process on your Mac. |
| **Client** | The web app, in a browser, Android PWA, or iOS app. |

Code, API and UI use these words. Never use "session".

## Product

- **Minimal from scratch:** kept small, fast, and self-contained.
- **Priority order:** UI feel → agent loop responsiveness → cold start → build speed → binary size → memory.
- **Single user, own machines:** runs locally on macOS (`darwin-arm64`), reached over Tailscale HTTPS from desktop and phone. No accounts, tenancy, or hosted service.

## Engine & storage

- **Engine:** `@earendil-works/pi-durable` on `@earendil-works/pi-ai`, pinned to exact versions behind thin host modules (`host/engine.ts`, plus `host/images.ts`, `host/providers.ts`, and `host/change.ts`). Chosen for crash-safe commits, `conversation.watch()` delta sync with reconnect catch-up, and built-in queueing, compaction, abort, and approval gates. Experimental APIs are why it stays pinned and isolated. Rejected: `pi-coding-agent` (no built-in sync), Vercel AI SDK (too thin), vendor CLIs (single-vendor, process-per-thread).
- **Low-latency streaming:** `settings.progress.partialIntervalMs: 0` with a `setImmediate` zero-delay timer (Bun's `setTimeout(0)` takes ≥1 ms). Chunks stream immediately while SQLite persists partials at most once per second.
- **Single-process concurrency:** one host process runs all threads. Threads block on network or child processes, not CPU; the event-loop budget watches main-thread stalls (a 4 MB fitted image's SQLite commit is a known ~14–16 ms stall inside `node:sqlite`).
- **Storage:** all slk data lives in `~/.slk` (`SLK_HOME`), nothing is read from `~/.pi`. All threads live in one `0600` SQLite file (`slk.db`) via `node:sqlite`. `slk.index` stores projects and thread rows for one-read startup; `slk_engine` tracks the pi-durable version, backs up to `slk.db.before-upgrade` before migrating, and refuses to open a newer schema.
- **Single-host lock:** `<home>/lock` is opened with `O_EXLOCK | O_NONBLOCK | O_CLOEXEC` via `node:fs` before touching the DB. Released by the OS even on `kill -9`; a second host exits immediately naming the first.
- **Projects & deletion:** a thread pins the folder it was created in. Deleting a project marks it deleted (freeing its name and folder) and archives its threads so they remain readable.
- **External files read:** `~/.slk/AGENTS.md` and `<project>/AGENTS.md` (re-read per request), skills in `<project>/.agents/skills` and `~/.agents/skills`, commands in `~/.slk/commands/<name>.md`.

## Tools, web & prompt budget

- **Fixed tool set:** `read`, `write`, `edit`, `bash`, `ask_user`, `plan`, `skill`, `web_search`, `web_fetch`. No plugins or MCP in `v0.1`.
- **Commands (`bash`):** 120 s default timeout, 600 s max, `/dev/null` stdin. Each command runs in its own process group, which slk kills on completion, timeout, Stop, or host exit (no background processes until `v0.5`). Active command PGIDs are noted in `<home>/running` and reaped on startup after `kill -9`.
- **Plans:** each call of `plan` has the whole list of steps, so the last one of a reply that did not fail is its plan, stored with the reply and read with `stepsOf` (`host/calls.ts`). The host keeps only the step under way, in memory, for the Live Activity.
- **Crash recovery:** `read`, `ask_user`, `plan`, `web_search`, and `web_fetch` are replay-safe (`replay: "safe"`). `bash`, `edit`, and `write` are never re-run after an interruption; the model is told what happened (with output committed so far) and decides. Crash loops stop at pi-durable's retry/restart limits.
- **Image worker:** `host/image-worker.ts` is an explicit entry point with embedded `@earendil-works/pi-images` WASM. It imports an unexported pi-durable internal file, so it must be re-verified on every engine upgrade; it never silently falls back to main-thread resizing (which blocks for ~120 ms).
- **Web tools (`host/web.ts`):** `web_search` and `web_fetch` each run as a separate low-effort request to the thread's own model using the provider's native web tool (injected via `onPayload`), returning the text answer with source URLs. They do not run inside the main turn because pi-ai drops provider-native tool state between turns; running on the thread's own model ensures the provider supports it, and low effort avoids multi-minute thinking stalls. Neither asks permission because requests go only to the active provider and never touch `localhost`.
- **Prompt budget & labels:** slk's own prompt (short rich-Markdown lines placed *before* `AGENTS.md` so user/project instructions win) stays under 500 tokens, and under 2,000 tokens including tool definitions and the bounded skill list — enforced in tests. A built-in `house-style` skill (`host/house-style.md`) loads on demand for long write-ups and can be overridden by a user or project skill of the same name. Activity labels and section titles cost zero extra model calls; only thread titles make a single cheap-model call after the first reply.
- **Queue, stop, resume & retries:** follow-ups live in pi-durable's `pi.inbox` (`onAbort: "keep"`, `afterFailedRun: "keep"`, `steeringMode: "all"`). Editing a follow-up and "Send all" patch `pi.inbox` atomically. Resume and Retry use pi-durable's `continue` while holding queued follow-ups back so the stopped/failed prompt finishes first. Retries use pi-durable's 3-step backoff (2, 4, 8 s) rather than provider `Retry-After` (which runs inside one call, hiding wait state and blocking Stop). Provider errors and logs are redacted (`host/redact.ts`) before storage.

## Security & permissions

- **Network & auth:** binds `127.0.0.1` only. Token in `<home>/token` (`0600`), sign-in link in `<home>/link` (printed only to a TTY, never logged). Everything under `/api/` (including WebSocket upgrades) requires the token cookie or `Authorization: Bearer`. Cookie name includes a token hash (avoids port collisions on localhost) and sets `Secure` when `X-Forwarded-Proto: https` is present. State-changing `/api/` requests and WebSocket upgrades require `Origin` to match `Host` or `X-Forwarded-Host`; no CORS headers. All secret files are written with `node:fs` because `Bun.write` ignores `mode`.
- **Permission gate (`host/gate.ts`):** file paths are judged by resolved real path + device/inode (`beforeTool`, tool entry, and wrapped execution env). Inside the thread's folder, `read`/`write`/`edit` never ask; outside it, all three always ask (including `read`, because content is sent to the provider). `~/.slk` (`SLK_HOME`) is always refused, including hard links. `bash` asks unless the exact trimmed command is allowed for the project or "Allow all" is enabled (no "safe command" heuristic). Approvals bind to an argument hash; declines are final for that call; waiting permissions and `ask_user` questions sleep in pi-durable without holding process resources and survive restarts.
- **Untrusted model content:** no raw HTML is rendered; links allow only `http:`, `https:`, `mailto:` (`noreferrer noopener`); DNS prefetching is disabled; remote images render as links to prevent data exfiltration. Project images are served via `/api/file` (`O_NOFOLLOW` + inode verification, PNG/JPEG/GIF/WebP magic-byte check only, `nosniff`, `CSP: sandbox`, `CORP: same-origin`).
- **Safe git inspection (`host/changes.ts`, file completion):** never runs `git diff` or `git status`, because repository config the agent can edit without permission can execute `core.fsmonitor`, clean/smudge filters, `textconv`, `diff.external`, or partial-clone fetches. Uses only `rev-parse`, `symbolic-ref`, `ls-tree`, `ls-files`, and `cat-file` there, with `core.fsmonitor=false`, `GIT_NO_LAZY_FETCH=1`, and `GIT_ALLOW_PROTOCOL=""`, reading files via `node:fs` and diffing with `diff`. Opening one file's diff asks git about that path only (`--literal-pathspecs`), so it does not grow with the repository; listing a folder's changes does (one `lstat` per file), unless the folder is watched. git is started by its real path, because macOS's `/usr/bin/git` stand-in adds ~3 ms to every start.

- **Folder watch (`host/watch.ts`):** a folder is watched (`fs.watch`, FSEvents) while a client has a thread of it open, and for 5 s after. Events are hints, never answers: they tell clients to ask (after 50 ms, then at most every 500 ms) and name where to look, and git and the files say what is there. A refresh after a change looks only at the changed paths. Everything is listed again when nothing changed since the last list (a tab opens), when `.git`, a `.gitignore`, the commit or the index changed, after 10 s of steady changes, and once the folder has been quiet for 3 s, so a missed event does not stay missed. Beginning or ending a watch makes the system drop recent events of the others, so those are listed whole too. Completion keeps its file list until something changes, 30 s at most. Clients are not told of changes in `node_modules`, git's own objects or slk's data folder. Features that need to know what changed should use this watch, not add one.

## Host, providers & service

- **Installer:** `install.sh` (README's `curl … | sh`) keeps a clone of `main` in `~/.local/share/slk`, or uses the clone it is run from, fetches the pinned Bun from npm when there is none yet, and runs `install-service`. Running it again updates slk.
- **Service:** `bun run install-service` builds and atomically installs `~/.local/bin/slk` and a `launchd` user agent (`~/Library/LaunchAgents/sh.hypr.slk.plist`, restarts on crash, stays stopped on clean exit). Logs rotate at 10 MB (`~/.slk/logs/slk.log` + `.1`): a line with its time for what the host does (`host/log.ts`: start and stop, threads by id, each push with its answer, devices, clients) on stdout, and for what fails on stderr; never a whole token, the link, or what a thread says. Holds `caffeinate -i -w <pid>` only while at least one thread is working.
- **Providers (`host/providers.ts`):** Anthropic, OpenAI, OpenAI Codex, OpenRouter, Google Gemini, Google AI Ultra (requires the user's own Google Cloud Desktop OAuth client — slk ships none), and xAI. Credentials live in `<home>/auth.json` (`0600`, atomic write), falling back to environment variables when unset; API keys are verified against the provider before saving. Settings live in `<home>/settings.json`. Google's APIs load lazily via `lazyApi` so their SDK stays out of idle memory.
- **Worktrees (`host/worktrees.ts`):** a thread can be created in a worktree of its own: `<repository>-<name>` beside the repository, on `slk/<name>`, from the last commit, named after the first words of its prompt. It is `Thread.folder`, so the gate, the tools and the Changes tab need nothing more. `git worktree add` would run hooks and filters that the agent can put into the repository's configuration without asking, so slk writes the worktree's few files in `.git` itself, and git only unpacks the commit (`read-tree`), from an empty repository that reads no configuration: a file of Git LFS stays a pointer until `git lfs pull`. None for a repository that leads to another one's files (a `.git` file, so also a linked worktree or a submodule, `commondir`, `alternates`, links in `.git`), nor where the commit links the project's folder out of the worktree. It takes git's own locks meanwhile, so `git gc` and `git branch` beside it do no harm. slk never removes a worktree a thread has; one that a killed host was making stays.
- **GitHub (`host/issues.ts`):** the host only lists a project's open issues, with its own `gh` in the project's folder. There `gh` starts only `git remote -v`, `git config --get-regexp` and `ssh -G <host>`, none of which runs a program that the repository's configuration names. What changes something on GitHub, such as opening a pull request, is the agent's to do through `bash`, so that the gate asks.

## Client, iOS shell & offline

- **Stack:** React 19 with Bun's React Compiler, Tailwind 4 compiled via `scripts/styles.ts` (`@tailwindcss/node` + `@tailwindcss/oxide` — avoids `bun-plugin-tailwind` limitations), and shadcn/ui (`base-luma`) on Base UI. Uses system fonts (`SF Pro` / `New York` / `SF Mono` on Apple; `Roboto` / `Georgia` / monospace elsewhere) with zero bundled font assets.
- **No editor library:** the composer is `contenteditable="plaintext-only"` with the CSS Custom Highlight API (`slk-ref`) colouring references in place. Keeps typing, undo, paste, and mobile keyboards native and avoids 66–117 KB gzip editor bundles.
- **No virtual-list library:** renders pi-durable's 50–100 entry window with `content-visibility: auto`, JS scroll anchoring (`overflow-anchor` disabled for Safari parity), and top-level block memoization over `@tanstack/markdown` + lazy per-language `@tanstack/highlight` grammars.
- **Rich Markdown in three layers:** (1) plain Markdown upgraded client-side on demand (sortable tables, image galleries + lightbox, footnote chips, synced task checkboxes `slk.ticked`, file/thread references); (2) interactive cards from tools/engine state, never model-formatted; (3) the on-demand `house-style` skill.
- **State split:** drafts stay on the device (`localStorage` + `slk-drafts` IndexedDB for attachments); queued follow-ups live on the host. Image bytes are stripped from transcript views and served individually from `/api/attachment` (`immutable`).
- **One inbox rule (`host/inbox.ts`):** shared by host and client — waiting (`permission`, `answer`) → `failed` → `unread` (excluding archived). Drives header counts, inbox groups, app badge, and push notifications so they never disagree.
- **Offline & updates:** service worker (`web/sw.ts`) caches the shell (network-first, 3 s timeout) and hashed `/assets/*` (cache-first) keyed by client build hash (`<meta name="slk-build">`). `web/kept.ts` caches lists, models, and the last 10 threads in IndexedDB (cleared on 401). Offline is strictly read-only — prompts are never queued offline. When the host serves a newer client hash, the UI shows `"Update available · Reload"` rather than reloading automatically. Dead sockets are detected with `ping` (1.5 s timeout on wake or after 25 s idle).
- **Mobile & native iOS shell (`ios/`):**
  - Android uses the installed PWA (`manifest.webmanifest`) with Web Push (`@block65/webcrypto-web-push`, declarative format with `app_badge` at top level, restricted to Apple/Google/Mozilla/Microsoft push hosts).
  - All iPhones (including iPhone Duo) use the native SwiftUI `WKWebView` app (`ios/`). The iOS Home Screen PWA is unsupported due to unfixable WebKit bugs on the Duo (post-rotation status-bar band and dead taps after keyboard dismissal).
  - The iOS app's notifications are APNs, sent by the host beside Web Push for the same inbox needs and badge. The app hands the page its device token (with the rail's side, at document start and live), the page gives it to the host (`subscribeApns`), devices are kept in `~/.slk/apns-devices.json` (`0600`). The host signs an ES256 provider token (50 min) with the team's APNs key `~/.slk/apns/AuthKey_<id>.p8` and `apns/config.json` (`keyId`, `teamId`, `topic`), which the agent cannot read (data folder). The key is the sender's credential: it must never ship in the app; any other host would need its own key or a relay. APNs needs HTTP/2: Bun's `fetch` with `protocol: "http2"` (experimental), which adds ~0.6 MB to the binary. A tap opens `/thread/<id>`; `apns-collapse-id` is the thread, so the newest replaces the older. What a permission or a question asks is in the push, which Apple could read, when it is short and no secret is found in it (`host/showable.ts`, best effort: a secret of an unknown form is sent); its buttons answer with `POST /api/answer`, in the background, with the cookie of the web view.
  - Live Activities (`host/live.ts`, `ios/Widgets`) are driven by the host, with ActivityKit pushes over the same APNs connection. The app gives its push-to-start token and each activity's own token with `POST /api/live`, since iOS wakes it for the latter with no page running; they are kept in `~/.slk/apns-live.json` (`0600`), so that a host that starts again goes on with, or ends, what the last one began. iOS may withhold an activity's token (until the user has allowed it, and from an app that was force-quit), and without it the host can neither update nor end it. So the host also wakes the app when such a thread ends, and the app, then and whenever it is opened, ends the activities of the threads that `GET /api/live` does not name. iOS may hold the wake-up back, and gives none to an app that was force-quit or has no notifications allowed: there only opening it helps. Updates are at most one in 10 s, except for a change of whether the thread waits and for which permission, and one in 10 min without a change, so that it does not go stale. What a thread is doing, and the permission it waits for, are in the push, which Apple could read, as far as a notification would show them: a command, a file's name, a search's query, a page's address. The buttons of a permission are `LiveActivityIntent`s (`ios/Shared`), which iOS runs in the app: it answers with `POST /api/answer`, as from a notification.
  - Signing and TestFlight: `ios/build.sh testflight` with the App Store Connect key (`~/.appstoreconnect/private_keys`); an App Manager key cannot use cloud signing, so the Apple Distribution certificate is in the login keychain and the profiles "slk App Store" and "slk Widgets App Store" (the widget extension's) in Xcode's folder; push requires the bundle's push capability and a profile made after it. TestFlight builds expire after 90 days (#65).
  - On the Duo, the native app draws a Liquid Glass rail (`Back`/`Threads` circle + `Review changes`/`New thread`/`…` capsule) in the status column whenever iOS provides a ≥76 pt side inset (hiding while the on-screen keyboard is up), or beside the clock when the ≥76 pt inset is at the top. It sits in the inset and never floats over the thread: the clock has that column anyway, and controls over text would cover it. It bridges state/actions with `web/rail.ts`. The web page adapts from viewport size, insets, `data-rail`, and `data-kbd` — never user-agent sniffing for layout.

## Transport

- **One WebSocket per client** (`/api/`): JSON messages validated strictly in `host/transport.ts`, with chord compact ops for thread updates (`web/sync.ts` is the only client file importing pi-durable/chord, size-gated to ensure tree-shaking).
- **Message size:** entries go out without what no client shows (picture bytes, the text of files that were read or attached, what the model thought). A view and an `entries` page hold at most 1 MB of entries, and the client pages the rest as usual. Messages of 4 KB and more are compressed (one shared compressor, ~0.1 ms for the lists of 200 threads, ~3 ms per MB).
- **Backpressure & reconnect:** whole project/thread lists are sent on change. Slow clients keep at most one in-flight update per open thread; pi-durable folds intermediate changes. A client that missed several entries of more than 2 MB together is disconnected, and gets the newest entries and a gap when it is back. Reconnects resume from the last seen entry (`from`) or insert a gap marker; in-flight requests fail on drop and are never auto-retried. A `send` carries a key the client made, stored with the prompt as pi-durable's `requestId`: the host takes one prompt per key and thread, and `sent` tells a client that lost the answer whether the prompt arrived.

## Toolchain, verification & budgets

- **Toolchain:** pinned Bun canary (`./node_modules/.bin/bun`) for install, format, lint, typecheck, test, bundle, and compile.
- **Executables:** release binary is `bun compile --production --trim --trim-locales=en --disallow-code-generation-from-strings --no-compile-function-source` with embedded brotli-only client assets (read lazily from `/$bunfs/`, decompressed on demand for non-brotli callers). `fn.toString()` gives no source there, unlike when run from source, so nothing may rely on it. Compiler slow-path gate fails on warnings, not notes.
- **Verification & CI:** `bun run verify` runs change-based verification (`scripts/verify.ts`, `scripts/test-select.ts`): parallel static checks (`fmt`, type-aware/import-boundary `lint --max-warnings=0`, `check`, `knip`), build + startup/idle-memory budget gates (`scripts/measure.ts --gate`) only when build inputs changed, and only affected tests against `dist/slk` (`scripts/test.ts`, ordered slowest-first). `bun run verify:all` / `bun run test:all` run the full suite unconditionally plus a source-mode smoke check. `bun run measure` runs the full quiet-machine budget suite. GitHub Actions (`.github/workflows/ci.yml`) skips pure docs/non-TS iOS pushes via `paths-ignore`, cancels superseded runs on `main` and PRs, runs a fast `plan` + `static`/unit job on `ubuntu-latest`, runs affected host and sharded Chrome tests in parallel on `macos-15`, and runs a nightly full `--all` safety net when `main` changed in the last 24h (with on-demand timing/memory budgets in `.github/workflows/measure.yml`).

### Budgets

KB and MB are decimal (`bytes / 1000`, `bytes / 1e6`). Measured on Apple M5 Pro (`dist/slk`, Chrome at 4× CPU throttling) via `bun run measure`.

| Metric | Budget | Current |
| --- | --- | --- |
| Cold start, exec to listening | < 20 ms | ~13.0 ms (19.6 ms with 3 leftover commands; 20–21 ms on a busier Mac) |
| Idle memory, no threads | < 40 MB | ~37.6 MB |
| Extra idle thread | < 3 MB | ~1.4 MB |
| Release binary | < 80 MB | ~75.0 MB |
| Engine overhead to first token | < 5 ms | ~0.7 ms (with wire) |
| Engine overhead per streamed chunk (p95) | < 2 ms | ~0.5 ms (with wire) |
| Chunk on wire after commit (p95, 8 threads × 2 clients) | < 5 ms | ~1.1 ms |
| Event-loop delay, 8 threads streaming (p99) | < 3 ms | ~0.9 ms (13–14 ms spike on 4 MB image commit) |
| slk's own system prompt | < 500 tokens | ~215 tokens |
| System prompt + tools (+ bounded skill list) | < 2,000 tokens | ~1,267 tokens (~1,817 with 200 skills; the tool of #30 needs about 150) |
| First-paint JS (brotli) | < 100 KB | ~94.2 KB |
| Warm open to cached transcript (100 entries) | < 300 ms | ~105–120 ms |
| Composer keystroke main-thread work (p95, 5k chars) | < 8 ms | ~4.7 ms |
| Navigation filter keystroke (p95, 200 threads) | < 8 ms | ~4.1–6.9 ms (the logo menu's first key 12 ms, #92) |
| Logo menu / switcher / palette open | 1 frame | 1st frame after key |
| Longest frame while reply or command streams | < 32 ms | 16.8 ms (once streaming begins) |
| Transcript current after returning to app | < 500 ms | ~41 ms |
