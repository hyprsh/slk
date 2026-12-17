# Design system

Visual language and style-session workflow for slk. The live app and [web/styles.css](../../web/styles.css) are the source of truth.

## Principles

- **Conversation as a document:** single focused column, no permanent sidebar, no chat bubbles, no avatars. First prompt is an H1, later prompts are H2s (serif); replies are plain sans prose with reply headings starting at H3.
- **Quiet chrome:** machine activity collapses to one muted line; copy/time/duration appear under replies on hover or focus (always visible on touch).
- **No large modals:** full forms (Settings, New project, Project settings) are pages in the main column with their own URL and Back/Forward. Only tiny confirmations (rename thread, delete project) and quick pickers (switcher, ⌘K palette) use dialogs.
- **One token system:** all colours come from CSS custom properties in `web/styles.css` (Tailwind's default palette is disabled). Never hardcode hex colours in components.

## Typography

| Role | Face | Token / rule |
| --- | --- | --- |
| UI & reply prose | System sans (`SF Pro` on Apple, `Roboto` on Android) | `--font-sans` |
| Prompts, page titles, question headings, blockquotes | System serif (`New York` via `ui-serif`, `Georgia` fallback) | `--font-serif` |
| Code, paths, diffs, commands | System monospace (`SF Mono` via `ui-monospace`) | `--font-mono` |

- Apple HIG type scale & optical tracking: desktop prose `15.5px / 1.60`, desktop composer `15px / 22px`, mobile prose & composer `17px` (`× --type-scale`, floored at `16px` on touch so iOS never zooms on focus), neutral `0` base body tracking (tighter negative tracking reserved for headings and body), and `1.60–1.62` mono leading.
- **Dynamic Type:** `ios/` bridges `UIFont.preferredFont(forTextStyle: .body).pointSize / 17` (clamped `0.88–1.35`) into `--type-scale` on `document.documentElement`.

## Semantic tokens

Defined for light (warm off-white `--bg: #fefefd`) and dark (`--bg: #191a1a`) in `web/styles.css`:

- **Surfaces & ink:** `--bg`, `--card`, `--soft`, `--faint`, `--fg`, `--mut`, `--note`, `--hint`, `--line`, `--edge`, `--on-fill`, `--archive-fill`.
- **Inbox dots:** `--wait` (amber/orange: needs you or failed), `--news` (blue: unread).
- **Decision cards (neutral hairline cards with semantic badges and capsule actions; quiet historical records once decided):**
  - Question: `--human` (blue radio check & pill)
  - Permission pending: `--tint` / `--caution` (amber header badge)
  - Permission approved: `--pass` / `--green` (green circular record icon & reviewed progress)
  - Permission declined / error card: `--red` / `--rvError` (red tag pill & declined record icon)
- **Inline references:** `--ref-ink` (subtle blue text, no pill; `/` commands show ⌘ + verb, skills show sparkles + verb once sent; coloured in place while typing).

## Layouts & responsiveness

- **Desktop:** centered column with `56px` header (`1fr auto 1fr`: logo + counts opening the translucent `396px` anchored Threads Hub popover, project/title with anchored "Your prompts" menu, quiet Changes toggle with diff dot + anchored `…`), left-edge prompt rail (hidden `< 541px`), composer at foot with unified `296px` Model & effort popover, optional ~49% balanced trailing Changes inspector.
- **Phone (`phone:` / `@phone:` variants):** `< 565px` width, touch screens `≥ 600px` tall, two-pane mode (`data-panes`), beside the native Duo rail (`data-rail`), or while the native on-screen keyboard is up (`data-keyboard`). Zero drawers: header simplifies to `< [● N]`, project over title (anchored "Your prompts" menu), quiet Changes button when diffs exist, and anchored `…` menu. Threads Hub and Changes open as full pushed pages; Model & effort and scope pickers share the same anchored menus; tap targets are ≥ `44px`.
- **Duo & two panes:** inside the phone frame, ≥ `760px` between side insets enables two panes (312 px Threads Hub + thread), while upright open Duo stays single-column, with the native rail in the clock's band. Opening Changes in two-pane mode opens a trailing split pane and auto-collapses the Hub pane. Beside the native iOS rail (`data-rail`: `left`, `right` or `top`), the web header is title-only, `…` omits rail actions, anchored menus stay clear of safe-area insets, and the column hides while the on-screen keyboard is up.

## Style sessions (design → check → implement)

When designing a new UI element or revising an existing one:

1. **Prototype in isolation:** create a small self-contained HTML preview in `docs/design/drafts/<name>.html` that reuses the real tokens from `web/styles.css` (both light and dark, desktop and phone widths, plus all states: empty, loading, error, long text).
2. **Inspect visually:** open it in a browser (and/or shoot screenshots) and iterate on spacing, hierarchy, states, and copy before wiring host/engine state.
3. **Implement & remove the draft:** build the real component in `web/` (or `ios/`), verify it visually in the live app (`bun run fidelity --out <name> --only <pattern>`), and delete `docs/design/drafts/<name>.html`. The shipped component is the new truth.
