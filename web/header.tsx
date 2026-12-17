// The header of the frame, as the design's "Focus thread" has it: the logo with the two counts of the inbox, which opens
// the menu of projects and threads, the project and the thread in the middle, and on the right the side panel's button
// and the menu. On the phone (web/side.ts): leading `< [● N]` back-to-Hub button (or `< Back` on sub-pages), centered
// project over title, trailing quiet Changes button when diffs exist, and `…`. Beside the Duo's native vertical rail
// (`rail`), all horizontal header buttons hide so only the quiet centered title remains (Apple Duo HIG).
import { ArrowLeft, ChevronDown, ChevronLeft, FileDiff, GitBranch } from "lucide-react";
import { type ReactNode, useSyncExternalStore } from "react";
import type { Project } from "../host/contract.ts";
import { IconButton } from "./controls.tsx";
import { Logo } from "./logo.tsx";
import { panel as sidePanel, setPanel } from "./side.ts";

/** A count of the inbox, after the dot in its colour. */
function Count({ dot, children }: { dot: string; children: number }) {
  return (
    <span className="flex items-center gap-[6px]">
      <span className={`size-[6.5px] shrink-0 rounded-full ${dot}`} />
      {children}
    </span>
  );
}

/** The branch of a thread that does not work in its project's folder, after the project's name: that of its worktree. */
export function Branch({ name }: { name: string }) {
  return (
    <span title={`On ${name}, not in the project's folder`} className="font-mono text-[0.92em]">
      <GitBranch aria-label="Branch" className="mr-[3px] inline size-[12px] align-[-1.5px]" />
      {name}
    </span>
  );
}

/** The logo's button, before the menus' script is there and after (web/workspace.tsx). */
export const logoClass =
  "rail:hidden tap relative mr-[6px] h-[37px] gap-[7px] rounded-[9px] px-[9px] leading-none max-[600px]:mr-[3px] max-[600px]:gap-1 max-[600px]:px-[6px] phone:mr-0 phone:h-[38px] phone:gap-[3px] phone:rounded-[10px] phone:pr-2 phone:pl-1";
/** The `…` button, before the menus' script is there and after (web/menu.tsx). */
export const moreClass =
  "rail:hidden tap phone:size-[38px] phone:rounded-full phone:[&_svg:not([class*='size-'])]:size-[19px]";

/**
 * What the logo's button says: how many threads wait for an answer or a permission or failed, and how many finished
 * and were not opened. On desktop: logo + counts + chevron. On phone: `<` back-to-Hub chevron with compact inbox pill
 * (or logo mark when inbox is quiet).
 */
export function logoButton(needsYou: number, unread: number) {
  const counts = needsYou > 0 || unread > 0;
  const urgent = needsYou > 0 ? needsYou : unread;
  return {
    label: `slk menu${counts ? ` · ${needsYou} ${needsYou === 1 ? "needs" : "need"} you, ${unread} unread` : ""}`,
    face: (
      <>
        <Logo className="size-[22px] max-[600px]:size-5 phone:hidden" />
        {counts && (
          <span className="mt-px mr-[5px] ml-2 flex h-4 items-center gap-[14px] border-l border-edge pl-[15px] text-[12.5px] leading-none font-[510] tracking-[-0.01em] tabular-nums phone:hidden">
            {needsYou > 0 && <Count dot="bg-wait">{needsYou}</Count>}
            {unread > 0 && <Count dot="bg-news">{unread}</Count>}
          </span>
        )}
        <ChevronDown
          data-chevron=""
          className="mt-[2px] ml-px size-[13px] text-mut max-[600px]:w-[11px] phone:hidden"
        />
        {/* Phone leading Hub control: `<` chevron + compact count pill (or quiet logo when inbox is clear). */}
        <ChevronLeft className="hidden size-[19px] stroke-[1.9] text-mut phone:block" />
        {counts ? (
          <span className="hidden h-5 items-center gap-1 rounded-full bg-soft px-[6px] text-[11.5px] leading-none font-[560] text-fg tabular-nums phone:inline-flex">
            <span className={`size-[6.5px] shrink-0 rounded-full ${needsYou > 0 ? "bg-wait" : "bg-news"}`} />
            {urgent}
          </span>
        ) : (
          <Logo className="hidden size-[18px] phone:block" />
        )}
      </>
    ),
  };
}

export function Header({
  logo,
  back,
  project,
  branch,
  title,
  panel,
  hasDiffs,
  menu,
}: {
  /** The logo's button, which opens the menu of projects and threads (or Hub on phone). */
  logo: ReactNode;
  /**
   * The button after the logo, which goes back: to the thread that ⌥J came from, or from a page (web/pages.tsx).
   */
  back: { label: string; go: () => void } | undefined;
  /** The project that is named before the title, if one is. */
  project: Project | undefined;
  /** The branch of the thread's worktree, if it works in one. */
  branch: string | null;
  /** The title of the thread that is open: the button that lists its prompts. Or what stands in its place. */
  title: ReactNode;
  /** Whether there is something the side panel could show: a thread. */
  panel: boolean;
  /** Whether the open thread has file diffs: lights up the quiet mobile Changes icon. */
  hasDiffs: boolean;
  /** The `…` menu. */
  menu: ReactNode;
}) {
  const open = useSyncExternalStore(sidePanel.subscribe, sidePanel.get);
  return (
    <header className="grid h-[56px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-[3px] px-[18px] phone:h-[50px] phone:gap-0 phone:px-[10px] [@media(max-height:730px)]:h-[49px] rail:h-[44px]!">
      <div className="flex items-center gap-[3px]">
        {/* On phone sub-pages (where Back is shown), `< Back` takes the leading slot without duplicating the Hub button. */}
        <span className={back ? "contents phone:hidden" : "contents"}>{logo}</span>
        {back && (
          <IconButton
            aria-label={back.label}
            title={back.label}
            className="tap rail:hidden phone:w-auto phone:gap-[3px] phone:rounded-[10px] phone:pr-2 phone:pl-1"
            onClick={back.go}
          >
            <ArrowLeft className="phone:hidden" />
            <ChevronLeft className="hidden size-[19px] stroke-[1.9] text-mut phone:block" />
            <span className="hidden text-[14.5px] font-medium text-fg phone:inline">Back</span>
          </IconButton>
        )}
      </div>
      <div className="flex min-w-0 items-center justify-center gap-2 text-[13px]">
        {/* The design leaves the project out of a narrow header that has a thread to name. */}
        {project && (
          <span
            title={project.folder}
            className={`max-w-[18vw] shrink-0 truncate text-mut ${title ? "max-[810px]:hidden phone:hidden" : ""}`}
          >
            {project.name}
          </span>
        )}
        {branch !== null && (
          <span className="max-w-[22vw] shrink-0 truncate text-mut max-[810px]:hidden phone:hidden">
            <Branch name={branch} />
          </span>
        )}
        {project && title && <span className="text-mut opacity-45 max-[810px]:hidden phone:hidden">/</span>}
        {title}
      </div>
      <div className="flex items-center gap-[3px] justify-self-end phone:gap-[2px]">
        {/* Desktop quiet Changes inspector button with diff-status dot when diffs exist. */}
        {panel && (
          <IconButton
            aria-label={open ? "Close side panel" : "Open side panel"}
            title={open ? "Close changes" : "Review changes"}
            aria-expanded={open}
            className="relative aria-expanded:bg-soft aria-expanded:text-fg phone:hidden"
            onClick={() => setPanel(!open)}
          >
            <FileDiff />
            {hasDiffs && !open && (
              <span className="absolute top-[5px] right-[5px] size-[6.5px] rounded-full bg-pass shadow-[0_0_0_2px_var(--bg)]" />
            )}
          </IconButton>
        )}
        {/* Mobile quiet Changes button: shown only when the thread has diffs and no native Duo rail owns it. */}
        {panel && hasDiffs && (
          <IconButton
            aria-label={open ? "Close changes" : "Review changes"}
            aria-expanded={open}
            className="tap rail:hidden relative hidden size-[38px] rounded-full phone:inline-flex [&_svg:not([class*='size-'])]:size-[19px]"
            onClick={() => setPanel(!open)}
          >
            <FileDiff />
            {!open && (
              <span className="absolute top-[7px] right-[6px] size-[7px] rounded-full bg-pass shadow-[0_0_0_2px_var(--bg)]" />
            )}
          </IconButton>
        )}
        {menu}
      </div>
    </header>
  );
}
