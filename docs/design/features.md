# Features

Every feature of slk: what it does, its states, edge cases, and milestone. Architecture and budgets are in [../architecture.md](../architecture.md); visual rules and design previews in [system.md](system.md).

Update an entry in place in the change that alters its behavior. Issue numbers are in `hyprsh/slk`.

| Milestone | Meaning |
| --- | --- |
| `v0.1` | The first version used daily |
| `v0.2` | Reliable and complete on the phone |
| `v0.3` | Parallel work |
| `v0.4` | Find your way in long threads |
| `v0.5` | See the result in the thread |
| Backlog | Wanted, not scheduled |

## Contents

- [Shell](#shell) · [Projects](#projects) · [Threads](#threads) · [Inbox](#inbox) · [Navigation](#navigation)
- [Thread](#thread) · [Activity](#activity) · [Stop and resume](#stop-and-resume) · [Questions](#questions) · [Permissions](#permissions) · [Errors](#errors) · [Changes](#changes) · [Rich content](#rich-content)
- [Composer](#composer) · [References](#references) · [Attachments](#attachments)
- [Phone](#phone) · [Offline](#offline) · [Push](#push) · [Settings](#settings) · [Host](#host)
- [Subagents](#subagents) · [Preview](#preview) · [Artifacts](#artifacts) · [Context](#context) · [Thread history](#thread-history)
- [Planned](#planned) · [Backlog](#backlog)

---

## Shell

`v0.1` · #9

One focused conversation column with no permanent sidebar.

- **Header:** the slk logo with two counts beside it (orange: threads that need you; blue: unread). The project and thread title are centred. On the right, a quiet Changes button (with a live green dot when the thread has diffs) and `…`.
- **Appearance:** light and dark. Follows the system unless Settings → Appearance keeps one; switching from `…` or the palette keeps that one too. The choice is kept per device, with no flash of the wrong theme on load.
- **Empty state:** with no project, "Where should we start?" and one button, "Add your first project".
- **Sign-in:** the link slk prints signs the browser in, including when pasted into an already-open tab. Without it, a screen takes the pasted token and says when it is wrong.
- **Connection:** while the host cannot be reached (after 0.5 s), a quiet "Reconnecting…" shows in the composer's row of tools, or at the foot of the window where there is no composer. What was on screen stays.

Edge cases: a wrong or revoked token returns to the sign-in screen and clears cached host state. A window narrower than the column lets the column fill the width. Threads live at `/thread/<id>` and new threads at `/project/<id>/new`; unknown IDs show "No such thread." or "No such project." `/` opens the inbox's first thread that needs you, else the last active thread, else "Start a thread" in the first project, and replaces the URL immediately so it never switches threads by itself. Back and Forward move through history.

## Projects

`v0.1` · #7, #9

A project is a name plus one working folder. Every thread in it starts in that folder.

- **Create and edit:** the first project is created in the empty state. Later ones use `/projects/new` (from the Hub scope menu, palette, or project chooser under "Start a thread"), then start a new thread in it. Editing uses `/project/<id>/settings` (from `…` or the Hub's project header). Both are pages in the main column with grouped cards and Back/Forward; leaving discards unsaved input.
- **Rules:** duplicate names, folders already owned by another project, and blank fields are refused with clear messages. A new project's folder is created when there is none, with those it is in; changing a project's folder needs one that exists. Names compare trimmed; folders resolve to real paths with `~` expanded.
- **Icon:** the first letter of the project name in a small rounded square.
- **Project settings:** name, folder, allowed commands, "Allow all" toggle (see [Permissions](#permissions)), and "Delete project".
- **Issues** (#44): the project's open GitHub issues, listed by the host's `gh`. They are a filter of the Hub beside All / Needs you / Unread once it shows a project (also `…` → Issues and the palette), in three groups: **In a thread** (with how the thread is doing, as the inbox says it), **Ready**, and **Blocked** (by which). The Hub's search finds them by number, words, people and labels. A row opens the issue; its hover button goes to the thread or starts one.
- **An issue** is a document at `/project/<id>/issue/<n>`, in a thread's column and type: title, author, assignees, labels, then rows to its threads, what blocks it and its pull requests, its text and its newest comments (at most 10), as a reply's Markdown. The foot has "Open on GitHub" and "Start a thread", which opens "Start a thread" with `Work on issue #44: <title>` and the link in the field, before what was typed there; nothing is sent. Why `gh` could not list them is shown as the host says it, with "Try again". The agent reads the issue and opens pull requests itself, with `gh` as a command that asks.
- **Instructions:** `~/.slk/AGENTS.md` and `<folder>/AGENTS.md` are included in every request, so edits apply on the next prompt.

Edge cases: a project whose folder is missing stays listed and marked as missing; its threads remain readable, new prompts are refused cleanly, and nothing is recreated. Changing a project's folder affects new threads only; existing threads keep their creation folder. Deleting a project asks confirmation, frees its name and folder, and archives its threads (readable in the archive, cannot be restored).

## Threads

`v0.1` · #7

One conversation with the agent.

- **Create:** ⌘⇧O, logo menu, palette, or `…` → New thread. Created on first prompt from "Start a thread" with Settings' default model and effort unless changed in the composer.
- **Worktree** (#40): under the composer of a new thread, "Project folder ▾" also offers a new worktree, for that thread alone. Its branch, its folder and that uncommitted changes are not in it are then told there, named after the prompt as it is typed. The prompt stays in the field until the worktree is made, and when it cannot be; other threads can be used meanwhile, and whoever is in one stays there. Where there can be none, the menu's entry says so. The header names the branch of a thread in a worktree after its project.
- **Title:** the first prompt shortened until a cheap model writes a title once after the first reply, in the prompt's language (names and quoted text in it do not decide the language). Manual renames win and are never overwritten.
- **States:** idle, working, waiting (permission and/or answer), stopped, failed.
- **Pin & archive:** pinned threads stay at the top of their project list. Archiving hides a thread from all lists except the archive; restoring brings it back. Nothing is deleted in `v0.1`.
- **Read / unread:** a thread becomes unread when a reply finishes and is marked read once shown while visible. Can be marked unread again by hand.
- **Concurrency:** any number of threads work at the same time in one host process.

Edge cases: two threads in the same folder can overwrite each other's files. A thread whose model is no longer connected keeps its history, notes it in the composer, and refuses prompts until another model is chosen.

## Inbox

`v0.1` · #16

The threads that need you. One shared rule drives header counts, inbox groups, app badge, and push so they cannot disagree.

A thread is in the inbox when:
1. **Needs you** (orange): waiting on a permission or question, or its last reply failed.
2. **Unread** (blue): finished and not yet opened (excluding archived threads).

Opening a thread clears Unread. Answering or deciding clears Needs you. Retrying or sending a new prompt clears Failed. Rows in Needs you say why ("Asks you a question", "Waiting for a permission", "Failed").

Edge cases: a thread open and visible on any device never becomes unread. A thread that both waits and has an unread reply counts once as Needs you. An archived thread that waits or failed still counts in Needs you; an archived unread thread does not.

## Navigation

`v0.1` · #16

- **Logo menu (Threads Hub)** (⌘⇧B): anchored translucent popover (`396px`) with a top `"Inbox ▾"` scope dropdown (Inbox, projects with counts, Add project, Archive, Settings), inline always-visible search, filter pills (`All`, `Needs you`, `Unread`, a project's `Issues`, `Mark read`), direct project settings / new thread / Settings buttons, row hover/context actions, and "Next thread" (⌥J) / "All threads" (⌘J) footer. Below 565 px it opens the full-screen phone Threads Hub.
- **Thread switcher** (⌘J): keyboard dialog with inbox groups (excluding open and archived threads), arrow navigation, and live filter. ⌥J jumps straight to the next thread needing you, offering a Back button in the header.
- **Palette** (⌘K): commands (pin, new thread, issues, new project, review changes, appearance, Settings) and thread search.
- **`…` menu:** crisp anchored menu grouped into Thread / Project / App: Review changes, Your prompts, Commands, Search threads (opens Hub search), Pin thread, Rename thread, New thread, Issues, Project settings, appearance, Settings.
- **Search:** matches every typed word against thread title, last line, and project name. Full-text search is for later.
- **Row actions:** mark read/unread (except the open thread), rename, pin, archive, or move to inbox from the archive (unless the project was deleted).
- **Prompt rail** (#10): muted dots on the left edge (hidden `< 541 px` and in the phone frame). Hover/focus shows prompt and time; click jumps to it. Active prompt dot is darker.
- **Title dropdown** (#10): anchored "Your prompts" menu with prompt count and active-prompt highlight; click jumps to any prompt.

`v0.4` · #34 · **Keyboard shortcuts dialog** (from `…` and ⌘K).
`v0.4` · #37 · **Named sections** in the title dropdown instead of shortened prompts.

Edge cases: shortcuts do not fire while a switcher, palette, menu search, or dialog field has focus (except Escape); ⌘-shortcuts (Ctrl off Mac) fire in the composer, ⌥J in no text field. Archiving the open thread leaves it open at its URL.

## Thread

`v0.1` · #10

The conversation reads as a document.

- **Prompts are headings:** first prompt is an H1, later ones are H2s, in serif.
- **Replies are prose:** no bubbles, no avatars. Everything written between two prompts is one reply.
- **Markdown:** headings (starting at H3 under prompts), emphasis, lists, links (new tab), blockquotes, inline code, and fenced code blocks. No raw HTML; remote images render as links; images from the thread's folder show inline through the host.
- **Streaming:** text streams with a caret. Threads open at the end and follow live output; scrolling away stops auto-follow and shows "Jump to latest" in the composer toolbar.
- **Reply actions:** Copy (Markdown), timestamp, and duration ("Took 24s") appear on hover/focus on desktop and always on touch.
- **Code blocks:** show filename when given (`ts scene.ts`, `title="scene.ts"`, `ts:scene.ts`, or `scene.ts`), else language; lazy syntax highlighting for 30 languages; copy button.
- **Long threads:** loads the newest 50–100 entries and fetches earlier ones on scroll or via "Load earlier", preserving scroll position. A reply is shown only once its prompt is loaded.

Edge cases: stopped and failed replies keep their partial text under their stopped/error block. Retrying or resuming replaces the cut-off answer once new text arrives. After a dropped connection with missed entries, a "Load what was missed" marker fetches the gap. Compaction shrinks only model context, never the visible thread.

## Activity

`v0.1` · #12

Consecutive tool calls collapse into one quiet line; prose written between calls stays in place.

- **While working:** spinner + current call ("Reading index.html", "Inspecting sunset.webp", "Editing scene.ts", "Writing notes.md", "Running bun test", "Searching the web for …", "Reading …"), or "Thinking…" between calls.
- **When done:** quiet hairline capsule pill with counted summary without extra model calls ("Explored 4 files, made 3 changes", "Edited 2 files, ran 6 tests · 24s", "Read 1 file, 1 failed"), showing elapsed time when ≥ 1 s. Test runs count commands invoking a test runner.
- **Expanded:** inset grouped card of ordered calls with monospaced outcome badges (lines read, `+3 −1`, duration, "Failed", "Exit 3"). Clicking a call opens its inset details well (command + output, edit diff, written content, web answer, or error reason); successful reads open nothing.
- **Live output:** a running command streams into a scrollable box (max 320 px) anchored at the bottom without disturbing thread scroll.
- **Tools:** `read` (fits images to model limits), `write`, `edit`, `bash`, `ask_user`, `plan`, `skill`, plus `web_search` and `web_fetch` (#61, running provider-native web tools in a separate low-effort request without asking permission).
- **Command limits:** 2 min default, up to 10 min if requested. Timeout, Stop, exit, or host shutdown kills the process group (no background processes until `v0.5`).

`v0.3` · #38 · **Step checklist** with live step indicator. The agent lists its steps with `plan`, and the Live Activity says the one under way; the list in the thread is missing.

Edge cases: long command output truncates for the model and UI to the last 2,000 lines or 50 KB (with a temp file holding the full output). Commands get empty stdin (`/dev/null`). ANSI colour codes show as plain text. Daemons that leave the process group (`setsid`) are not killed.

## Stop and resume

`v0.1` · #11, #13

- **Stop:** the composer's send button switches to Stop while working and the field is empty. Aborts the reply and kills any running command's process group. Keeps partial text with a "Stopped · 4.2s" line and a **Resume** button on the last reply.
- **Resume:** available on the last reply when stopped and idle. Continues from the last completed step without a new prompt, replacing the cut-off answer; stopped wait time is excluded from reply duration.
- **Crash/restart recovery:** interrupted threads resume automatically. `read`, `ask_user`, `plan`, `web_search`, and `web_fetch` replay safely; interrupted commands/edits/writes are never re-run (the model is told they were interrupted, with committed output, and decides). Orphaned command process groups are reaped on next start. Waiting permissions and questions remain waiting.

Edge cases: stopping declines waiting permissions and ends waiting questions. Queued follow-ups stay queued: Resume finishes the stopped reply first, then processes follow-ups in order; sending a new prompt queues behind them. Crash loops stop at retry/restart limits.

## Questions

`v0.1` · #14

The agent asks and you choose.

- **Tool:** `ask_user` takes a question and 2–6 options (title + optional description). Waits without holding host resources and survives restarts.
- **Card:** inline elevated hairline card where the call occurred, with serif question, grouped radio options with circular check indicators (arrow keys + Enter), and capsule "Confirm choice". Never steals focus from the composer.
- **Answered:** collapses to a quiet historical record showing the question and "You chose: …" (or "You answered: …" for free text), expanding read-only. If stopped before answering, shows "Not answered".
- **Composer & pill:** while a question waits, the composer switches to "Answer the question…" and sends free text as the answer instead of queueing a follow-up. A pill ("1 question" / "2 questions") jumps to the first waiting card when off-screen (always shown on phone).

`v0.3` · #39 · **Change an answer:** goes on from the question in a new thread of the same folder, with the same title, model and effort; the question's card there shows the new answer. The old thread stays, and is stopped if it works. Files are not put back: what was done after the old answer is still in the folder, which the agent is told and the page has to say. The host does it (`changeAnswer`); the button is missing.

Edge cases: multiple questions in one reply can be answered in any order; the pill and typed answers target the first waiting question. If a question is answered elsewhere while typing, sending is refused and the text stays in the field. Waiting questions in archived threads still count in the inbox.

## Permissions

`v0.1` · #15

The agent asks before running a command or touching files outside the thread's folder.

- **Policy:** `read`, `write`, and `edit` never ask inside the thread's folder and always ask outside it (naming the real path). `~/.slk` is always refused without asking. `bash` asks unless that exact trimmed command was allowed for the project or "Allow all" is on (commands only; no "safe command" list).
- **Card:** elevated hairline card with amber semantic header badge, folder path, serif action title, inset command/path well, and model-provided plain-text description. Outside writes/edits also preview a scrollable diff (up to 1,000 lines / 50 KB, or note binary/large/apply errors). Invisible and bidirectional control characters render visibly as `⟨U+…⟩`.
- **Actions:** capsule buttons — "Always allow…" (commands only, with confirmation step), Decline, Allow once. Collapses to a quiet historical record with tinted green approved or red declined icon that expands on click.
- **Persistence:** waiting permissions survive restarts, count in Needs you, and trigger push.

Edge cases: approvals bind to the exact tool arguments (resolved path + hash); a changed symlink or argument asks again. Declines are final for that call; Stop declines waiting permissions. Multiple permissions can wait simultaneously and sync across devices.

## Errors

`v0.1` · #22

- **Automatic retries:** rate limits, overloads, provider 5xx errors, and dropped streams retry 3 times (2, 4, 8 s backoff) with a live countdown line ("Waiting 8s to retry · rate limited"). Missing/rejected keys, quota exhaustion, refusals, and context overflow do not retry.
- **Error card:** elevated hairline card with tinted red semantic tag ("Rate limited", "The model could not be reached", "Out of context", …), Retry summary (including queued follow-up count), redacted provider **Details**, and capsule **Retry** on the last reply. Enters the inbox as failed; retrying or sending a new prompt clears it.
- **Sign-in & missing model:** auth errors name the provider and include an "Open Settings" button (`/settings#providers`); removed models point to the model chooser.

Edge cases: secrets are redacted from provider messages before storage or display. Earlier failed replies keep their card with Details and without Retry. Queued follow-ups stay queued behind a failed reply until retried or removed.

## Changes

`v0.1` · #17

Reviewing what the agent changed.

- **Inline diff card:** under each finished reply that wrote or edited files, showing the git branch pill, file count, line counts, and "n / m reviewed" with progress bar. Files start closed and expand to syntax-highlighted diffs with line numbers.
- **Mark reviewed:** per-file pill toggle synced across devices. Marking an open file closes it and opens the next unreviewed file. Any later change to the file unreviews it across all cards.
- **Changes inspector:** opened via header Changes button, `…` → Review changes, or ⌘K. Shows beside the thread on desktop (~49% balanced split, no single-tab chrome) with branch/file/line metadata strip, as a trailing split pane on wide open Duo (auto-collapsing the Hub pane), and as a full pushed page on compact phone / closed Duo / upright Duo. Lists all folder changes since the last commit (including untracked files) without running `git diff`/`git status`; without git, shows the thread's own writes and edits. Updates live while it is open, also for edits made outside slk and for commits; also refreshes on reconnect and on tab visibility.

Edge cases: files over 1 MB, diffs over 1,000 changed lines, and binary files show a summary instead of a diff. Command-made changes appear in the Changes tab, not the inline card. Two threads in the same folder share the folder's git diff in the tab. A commit made outside slk shows live only when the project's folder holds the repository's `.git` folder (not for a subfolder or a linked worktree); elsewhere it shows at the next change or refresh. So does a change in `node_modules` that git does not ignore. A project folder that is or holds your home folder is not watched.

## Rich content

`v0.1` · #20

Replies look designed with any model without spending heavy prompt context.

- **Client-upgraded Markdown** (loaded lazily on first use): framed sortable tables, consecutive project images as a 16:9 gallery with immersive dark Liquid Glass lightbox (filename + counter pill, Download, Close, arrow keys, side chevrons, swipe, and bottom thumbnail scrubber), numbered footnote citation chips + collapsed "N sources" list, synced circular task checkboxes, serif italic blockquotes, and live file/thread references.
- **Structured cards:** questions, permissions, diffs, and errors come from tools and engine state, never model formatting.
- **House style:** a few prompt lines plus the built-in `house-style` skill loaded on demand for long write-ups (overridable by a user or project `house-style` skill). Total slk prompt + tools stay under the 500 / 2,000 token budgets.

`v0.5` · #45 · **Safe remote images.**

Edge cases: no raw HTML renders; remote images stay links. Ticked checkboxes sync across devices without entering model context and are disabled while a reply is still streaming.

## Composer

`v0.1` · #11

- **Field:** native `contenteditable="plaintext-only"` with no editor library; grows up to a cap, then scrolls. Enter sends and Shift+Enter adds a line on desktop; Return adds a line and the button sends on touch (16 px text).
- **Start a thread:** centered composer on empty projects or "New thread", with a project switcher, the choice of a [worktree](#threads) and the folder path; first prompt creates the thread and sends atomically.
- **Model & effort:** unified compact anchored popover (`296px`) across desktop, phone, and Duo with a segmented Effort bar on top and enabled models underneath, stored per thread on the host and applied to the next prompt.
- **Queue:** sending while working queues follow-ups on the host in a tucked tray above the composer ("Queued · 2"), visible across devices. Items can be edited (restoring the draft afterwards), removed, or sent immediately via capsule "Send all" (marked "Sending" until taken in at the next tool round or reply end).
- **Drafts:** stored locally per thread (and per new-thread project) with attached files; survive reloads and clear on send.
- **Toolbar:** `+` (attachments), "Jump to latest" or waiting-question pill, model/effort picker, and send/Stop button.

Edge cases: offline, drafts are preserved and send is disabled with "Reconnecting…". Pasted rich text becomes plain text. Refused prompts restore into the field with an inline error line.

## References

`v0.1` · #18

Naming commands, skills, files, and threads inside prompts.

- **Autocomplete:** `/` as the first word lists commands and skills; `@` anywhere lists project files (respecting `.gitignore`) and threads. Opens upward; arrows, Enter/Tab, Escape, or tap inserts the raw syntax (`/name`, `@path`, `@"path with spaces"`, `@thread:<id>`).
- **Styling:** coloured in place while typing in the composer. Once sent (and in queues/prompt lists), commands show ⌘ + verb, skills show sparkles + verb, and files/threads appear in reference blue without prefixes. Disabled while answering a waiting question.
- **Sources & expansion:** commands come from `~/.slk/commands/<name>.md`; skills from `<project>/.agents/skills`, `~/.agents/skills`, and built-in `house-style` (loaded via `skill` tool without asking). Sent prompts keep the typed text in the thread while the host expands commands, skills, text files (up to 2,000 lines / 50 KB each, 100 KB total), and thread summaries into the model message.

`v0.4` · #36 · **Reference previews:** hover/focus card on desktop, bottom sheet on touch.

Edge cases: non-existent files stay plain text. Files outside the project folder, in `~/.slk`, directories, images, and binaries are named rather than inlined (so `read` and permissions still apply).

## Attachments

`v0.1` · #19

- **Adding:** `+` opens the system file picker (including photos/camera on phones); paste and drag-and-drop also attach.
- **Before sending:** images show a thumbnail, name, and pixel dimensions (clicking opens a lightbox); text files show name and KB. Stored locally in the draft and uploaded only on send.
- **After sending:** images render under the prompt (opening in the lightbox) and text files show their names. Images are fitted to model limits on upload and served by URL so transcript views stay small.

Edge cases: models without image input receive a placeholder and the composer warns before sending. Non-image attachments pass as UTF-8 text up to 256 KB; non-image binaries are refused. Prompts still require text. Queued follow-ups retain their attachments when edited.

## Phone

`v0.1` · #24, #25, #62, #73

Zero drawers: navigation uses a clean pushed stack (or 2-pane split on wide open Duo) and crisp anchored menus.

- **iPhone** (`< 565 px` or phone frame): header shows `< [● N]` back-to-Hub button (amber needs-you / blue unread dot + count; left-edge swipe also goes back), project over title (taps to anchored "Your prompts" pull-down menu), quiet Changes button when the thread has diffs, and anchored `…` overflow menu. Sub-pages (`Settings`, `New project`, `Project settings`, `Changes`) push cleanly with `< Back`.
- **Threads Hub:** full-parity mobile thread list with top-mounted controls — `"Inbox ▾"` scope dropdown (Inbox, Projects, Add project, Archive, Settings), top Search (matches across every project and the archive), inline filter pills (`All`, `Needs you`, `Unread`, a project's `Issues`, `Mark read`), and Mail/Notes row gestures (swipe right Read/Unread, swipe left Pin/Archive, long-press context menu).
- **Apps:** Android uses the installed PWA (`standalone`, web push). All iPhones (including iPhone Duo) use the native SwiftUI `WKWebView` app (`ios/`); the iOS Home Screen web app is not supported. There a web link opens in the installed app that claims it, else in Safari's view over the thread, which keeps its place and draft; links in Settings (provider sign-in) open Safari itself.
- **iPhone Duo:**
  - **Native vertical rail:** whenever iOS provides a ≥ 76 pt side inset, the iOS app draws the status-column Liquid Glass rail ordered per Apple's Designing for iPhone Duo HIG — top navigation circle (`Back` on pushed views/modals, `Sidebar` toggle on wide open Duo, `<` Threads on closed Duo, with inbox dot) under the clock, and at the foot, level with the composer and by the thumb, the vertical action capsule (`Review changes` with green diff dot, `New thread`, and `…` overflow). Every posture has the same buttons in the same order (#85); on a pushed page or a dialog the rail is `Back` alone. The web header becomes title-only (zero competing horizontal buttons), `…` omits items already in the rail capsule, and the rail hides cleanly while the on-screen keyboard is up (#62).
  - **Wide open (two panes):** ≥ 760 px between side insets shows the Threads Hub beside the thread (`312 px` leading pane); `Changes` opens as a trailing split pane and auto-collapses the Hub pane. Anchored menus stay beside their triggers and clear of safe-area insets.
  - **Upright open:** stays in a single focused mobile column (no cramped 2-pane split). Where iOS provides a ≥ 76 pt top inset and none at a side, the same rail lies in that band, left of the clock, also while the keyboard is up, and the web header is title-only (#57, #84). The page stays in the mobile frame even while the on-screen keyboard shrinks viewport height (#62).
- **Touch:** nothing requires hover; prompt rail is replaced by "Your prompts"; interactive targets are ≥ 44 px and stay inside safe areas.

Edge cases: folding and unfolding preserves scroll position, drafts, and DOM, hand-offs modal Hub cleanly into the leading pane, and collapses the leading pane when unfolding with Changes open.

## Offline

`v0.1` · #26

- Opens from cache with no network after one online visit, showing cached lists, models, and the last 10 opened threads (without image bytes). Live host state replaces cached state on connect.
- Strictly read-only offline: actions fail immediately, nothing queues, and drafts stay local. Reconnects with backoff up to 5 s (and immediately on visibility/online). Dead sockets are detected by ping (1.5 s on wake, 25 s idle).
- Host client updates show `"Update available · Reload"` in the connection bar rather than reloading automatically; drafts survive Reload.

Edge cases: a prompt whose response was lost mid-drop is not auto-resent: it goes back into the draft, and leaves it on reconnect if the host has it after all (also after the page was closed). Sending the same text again never makes a second prompt. Signing out (or a 401) clears cached host state on the device.

## Push

`v0.1` · #23

- Fires once per new inbox need (waiting permission/question, unread finish, or failure) naming project, thread, and reason; newer notifications replace older ones for the same thread. Tapping opens the thread.
- Suppressed while the thread is open and visible on any device. App badge mirrors the inbox count.
- **Web Push** on desktop and Android: enabled per device in Settings.
- **iOS app** (#64): asks for notification permission on first launch and registers itself with the host; Settings → Notifications says notifications are managed in iOS Settings. Shown as banners while the app is open too. A badge-only update clears or lowers the badge when needs go away without a new notification.
- **Answering from the iOS notification** (#66): a permission has Allow and Decline, a question its options and Answer…, without opening the app. Allow is there only when the notification shows everything it allows: a short command without hidden characters, letters written from right to left, long gaps, or what looks like a secret, or the file to read; a change of a file or any other command has Decline alone, and a question that cannot be shown so has no buttons. Everything but Decline wants the phone unlocked. The host takes an answer only for what still waits; one that comes too late says "Not answered" in a notification, and one the host did not confirm says so. What else waits in the thread then gets a notification of its own.
- **Live Activity** (#67): a thread that has worked for 15 seconds without a visible page showing it gets one on the lock screen and in the Dynamic Island, also when it was started on the Mac: its title, what it is doing (the step of its plan, or "Running bun test", "Thinking…") or waits for, and for how long; slk's mark turns amber when it needs you. While it waits for a permission, it shows the command or the file with Decline and, when all of it is on the card (at most 60 plain characters, and by the rules of the notification), Allow, which wants the phone unlocked; else "Open to review". What a notification would not show of a command is left out ("Running a command"). It goes when the thread has ended, whose result is a notification, or, where iOS did not let the host end it, when the app is next woken or opened. Tapping it opens the thread. With no news from the host for 15 minutes it says so.

Edge cases: Web Push requires HTTPS. Rejected subscriptions (404/410) and app devices APNs no longer accepts (410, `BadDeviceToken`, `Unregistered`) are pruned; the host sends only to Apple, Google, Mozilla, and Microsoft push endpoints. Turning notifications off in iOS Settings leaves the device registered: APNs accepts what iOS then does not show. Without the APNs key on the host, the app gets no notifications and the host logs that once.

## Settings

`v0.1` · #21

Page at `/settings` in the main column (anchors `#providers`, `#models`, `#appearance`, `#notifications`, `#about`), full width on phone.

- **Providers:** Anthropic, OpenAI, OpenAI Codex, OpenRouter, Google Gemini, Google AI Ultra (using the user's own Google OAuth client, see [README.md](../../README.md)), and xAI. Supports verified API keys and provider sign-in flows (resumable across devices). Credentials live in `~/.slk/auth.json`, falling back to environment keys.
- **Models:** default model/effort for new threads, title model, and searchable toggle list of models exposed in the composer. Changes apply immediately to all clients; existing threads keep their model.
- **Appearance:** System (the default), Light or Dark, per device. The iOS app's own parts (status bar, rail, "Can't reach slk") take it too, also at the next launch.
- **Notifications & About:** per-device push toggle, version, and data folder. In the iOS app, About also has the number of its TestFlight build and in how many days it expires.

## Host

`v0.1` · #5, #6, #8, #27, #28, #29, #48

- Single AOT-compiled `darwin-arm64` executable with embedded client assets, storing data in `~/.slk` (`slk.db`, single-host file lock).
- Binds `127.0.0.1` only with token auth (`~/.slk/link`, never logged) and `Secure` cookies behind HTTPS proxies.
- Managed as a `launchd` user agent (`bun run install-service` / `remove-service`), rotating logs (`~/.slk/logs/slk.log`) and holding `caffeinate` while any thread works.
- Enforces size, token, startup, and idle-memory budgets in `bun run verify` and full benchmarks in `bun run measure`.

---

## Subagents

`v0.3` · #30

The agent hands parts of a task to helpers. The thread shows one block ("3 subagents · 2 running", elapsed time, pause) with expandable rows per subagent; completed blocks collapse to one muted line.

To settle: subagent model/effort; how questions and permissions route; what pause means for running commands.

## Preview

`v0.5` · #31, #89

A reply can carry a live preview of a page the agent built, opening in the side panel's Preview tab (with phone-width and full-width toggles), plus background commands (e.g. dev servers) and "Apply to preview" on questions.

To settle: isolating preview origin from slk's origin and token; background process lifecycle across restarts.

## Artifacts

`v0.5` · #32

Published demos, charts, or designs that open beside the thread with a shareable link.

To settle: whether artifacts share the Preview panel; whether links work without sign-in.

## Context

`v0.4` · #35

Context card showing fill percentage, token count, category breakdown (Conversation, Tool output, Project files, Instructions), and manual "Compact context". Automatic compaction already runs in `v0.1`.

To settle: entry point; how categories are counted.

## Thread history

`v0.4` · #33

"Thread history" entry in `…` and ⌘K.

To settle: what it shows (turns, changes, compaction points, forks) and whether points can be restored.

---

## Planned

Features for `v0.3` and later without a section of their own yet.

| Feature | Milestone | Issue | Note |
| --- | --- | --- | --- |
| Interactive widgets in replies | `v0.5` | #52 | Charts, diagrams and more, drawn from data |
| Generate and edit images | `v0.5` | #90 | With any connected provider that can |

## Backlog

| Feature | Issue | Note |
| --- | --- | --- |
| MCP servers | #41 | Tool definitions count toward the prompt budget |
| Scheduled tasks | #42 | Prompts that start a thread on a schedule |
| Multiple hosts | #43 | Other slk hosts in one client |
| Linux builds | #46 | Needs a release pipeline and a service unit |
