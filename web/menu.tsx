// The menus: the `…` menu, the list of a thread's prompts under its title, the composer's list of models and efforts,
// the chooser of a new thread's project, and the navigation: the logo's Hub popover (web/workspace.tsx), the switcher,
// the palette and the dialogs of projects and threads (web/navigation.tsx). Loaded after first paint (web/menus.ts).
// Unified crisp anchored menus across desktop, mobile and Duo (zero bottom-sheet drawers).
import { cn } from "cn";
import {
  Check,
  CircleDot,
  Command,
  Ellipsis,
  FileDiff,
  ListTree,
  Moon,
  PenLine,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Settings2,
  SquarePen,
  Sun,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import type { Effort, ModelChoice, Project, Thread } from "../host/contract.ts";
import { go } from "./address.ts";
import { appearance } from "./appearance.ts";
import { IconButton, QuietButton } from "./controls.tsx";
import { type Handover, Item, popup } from "./entries.tsx";
import { moreClass } from "./header.tsx";
import { Mark } from "./mark.tsx";
import { composerField, hide, openPage, show, surface, useNarrow, useSurface, withCommand } from "./navigate.ts";
import { PhoneChanges } from "./phone.tsx";
import { start } from "./push.ts";
import type { Reader } from "./reader.ts";
import { Words } from "./references.tsx";
import { layout, panel, railSideStore, setPanel } from "./side.ts";
import type { OpenThread, Status, Sync } from "./sync.ts";
import { type Prompt, promptsOf } from "./transcript.ts";

export { Navigation } from "./navigation.tsx";
export { PageView } from "./pages.tsx";
export { PhoneThreads } from "./phone.tsx";
export { Where } from "./where.tsx";
export { Workspace } from "./workspace.tsx";

const noPrompts: readonly Prompt[] = [];
const noSubscribe = () => () => {};

const providerLabels: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  "openai-codex": "Codex",
  openrouter: "OpenRouter",
  google: "Google",
  "google-gemini-cli": "Google",
  xai: "xAI",
};

/**
 * The title of a thread as the trigger of a crisp anchored pull-down menu listing the thread's prompts.
 * Unified across desktop, mobile and Duo; synced with `surface` and `reader.prompt` for active-row highlighting.
 */
export function Prompts({
  thread,
  reader,
  className,
  children,
  defaultOpen,
  autoFocus,
}: Handover & { thread: OpenThread; reader?: Reader; className: string; children: ReactNode }) {
  // The list is the same one until a prompt is added, so a reply that streams renders nothing here.
  const prompts = useSyncExternalStore(thread.subscribe, () => {
    const { view } = thread.get();
    return view ? promptsOf(view) : noPrompts;
  });
  const activePrompt = useSyncExternalStore(reader?.prompt.subscribe ?? noSubscribe, () => reader?.prompt.get() ?? -1);
  const open = useSurface()?.kind === "prompts";
  useEffect(() => {
    if (defaultOpen) show({ kind: "prompts" });
  }, [defaultOpen]);
  useEffect(
    () => () => {
      if (surface.get()?.kind === "prompts") hide();
    },
    [],
  );
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) show({ kind: "prompts" });
        else if (surface.get()?.kind === "prompts") hide();
      }}
    >
      <DropdownMenuTrigger
        render={
          <QuietButton autoFocus={autoFocus} className={className}>
            {children}
          </QuietButton>
        }
      />
      <DropdownMenuContent
        align="center"
        sideOffset={7}
        aria-label="Your prompts"
        className={cn(
          popup,
          "max-h-[min(380px,var(--available-height)-16px)] w-[min(340px,calc(100vw-24px))] overflow-y-auto",
        )}
      >
        <div className="flex items-center justify-between px-[10px] pt-1 pb-1.5 text-[11.5px] font-[560] text-mut">
          <span>Your prompts</span>
          <span className="tabular-nums">{prompts.length}</span>
        </div>
        {prompts.map((prompt, index) => (
          <Item
            key={prompt.key}
            aria-current={index === activePrompt ? "location" : undefined}
            className={cn(
              "items-start text-[13px] leading-[1.4] phone:min-h-[44px] phone:py-2.5 phone:text-[14px]",
              index === activePrompt && "bg-soft",
            )}
            // At once: on the way, entries would take their height and move the prompt (web/thread.tsx).
            onClick={() => {
              hide();
              document.getElementById(prompt.key)?.scrollIntoView({ block: "start" });
            }}
          >
            <span className="min-w-[1.2ch] pt-px text-[11.5px] text-hint tabular-nums">{index + 1}</span>
            <span className="truncate phone:line-clamp-3 phone:whitespace-normal">
              {prompt.got === undefined ? prompt.text : <Words text={prompt.text} got={prompt.got} />}
            </span>
          </Item>
        ))}
        {prompts.length === 0 && (
          <p className="px-[11px] py-[10px] text-[13px] leading-[20px] text-mut">No prompts yet.</p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const modelChoice =
  "cursor-pointer gap-2 rounded-[10px] py-[8.5px] pr-9 pl-[11px] text-[13.5px] leading-[20px] font-normal aria-checked:bg-soft aria-checked:font-[540] phone:min-h-[44px] phone:py-2.5 phone:text-[14.5px] [&_svg]:size-[15px]! [&_svg]:stroke-2 [&>[data-slot$=indicator]]:right-[11px] after:ml-auto after:text-[11.5px] after:font-normal after:text-hint after:content-[attr(data-provider)]";

const effortChoice =
  "flex h-[30px] cursor-pointer items-center justify-center truncate rounded-[7.5px] px-1.5 py-0 text-center text-[12px] font-[520] text-mut transition-colors phone:min-h-[44px] phone:text-[12.5px] focus:bg-hover focus:text-fg focus-visible:outline-2 focus-visible:outline-focus aria-checked:bg-card aria-checked:text-fg aria-checked:shadow-[0_1px_2px_#00000014] aria-checked:focus:bg-card [&>[data-slot$=indicator]]:hidden";

/**
 * The composer's button for the model and effort: unified compact anchored popover across desktop, mobile and Duo
 * with a segmented Effort bar on top and the Model list underneath.
 */
export function Models({
  models,
  model,
  effort,
  effortName,
  choose,
  className,
  children,
  defaultOpen,
  autoFocus,
  ...button
}: Handover & {
  models: readonly ModelChoice[];
  /** What is chosen. Nothing when the model that was chosen is no longer one of the host's. */
  model: ModelChoice | undefined;
  effort: Effort | undefined;
  effortName: (effort: Effort) => string;
  choose: (picked: { model?: ModelChoice; effort?: Effort }) => void;
  className: string;
  children: ReactNode;
  "aria-label": string;
  "aria-description"?: string;
}) {
  const key = (item: ModelChoice) => `${item.provider}/${item.id}`;
  const efforts = model?.efforts ?? [];
  return (
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger
        render={
          <QuietButton autoFocus={autoFocus} className={className} {...button}>
            {children}
          </QuietButton>
        }
      />
      <DropdownMenuContent
        side="top"
        align="end"
        sideOffset={8}
        aria-label="Model and effort"
        className={cn(
          popup,
          "flex max-h-[min(420px,var(--available-height)-16px)] w-[min(296px,calc(100vw-24px))] flex-col overflow-hidden p-[6px]",
        )}
      >
        {efforts.length > 0 && (
          <>
            <div className="shrink-0 px-[10px] pt-1 pb-1.5 text-[11.5px] font-[560] text-mut">Effort</div>
            <DropdownMenuRadioGroup
              aria-label="Effort"
              value={effort ?? ""}
              onValueChange={(picked) => choose({ effort: picked as Effort })}
              className="mx-1 mb-1.5 grid shrink-0 gap-[3px] rounded-[10px] bg-soft p-[3px]"
              style={{ gridTemplateColumns: `repeat(${Math.min(efforts.length, 4)}, minmax(0, 1fr))` }}
            >
              {efforts.map((level) => (
                <DropdownMenuRadioItem key={level} value={level} closeOnClick className={effortChoice}>
                  {effortName(level)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator className="mx-2 my-1.5 shrink-0 bg-line" />
          </>
        )}
        <div className="shrink-0 px-[10px] pt-0.5 pb-1 text-[11.5px] font-[560] text-mut">Model</div>
        <DropdownMenuRadioGroup
          aria-label="Model"
          value={model ? key(model) : ""}
          onValueChange={(picked) => choose({ model: models.find((item) => key(item) === picked) })}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {models.map((item) => (
            <DropdownMenuRadioItem
              key={key(item)}
              value={key(item)}
              closeOnClick
              data-provider={providerLabels[item.provider] ?? ""}
              className={modelChoice}
            >
              <span className="truncate">{item.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The side panel / Changes view while open:
 * - Desktop (`!narrow`): balanced ~49% trailing inspector pane (`Panel`).
 * - Wide open Duo (`narrow && panes`): trailing split pane beside the thread (auto-collapsing Hub).
 * - Compact phone / Duo closed / upright Duo (`narrow && !panes`): full pushed page (`PhoneChanges`).
 */
export function SidePanel({
  sync,
  status,
  project,
  thread,
}: {
  sync: Sync;
  status: Status;
  project: Project;
  thread: Thread;
}) {
  const open = useSyncExternalStore(panel.subscribe, panel.get);
  const { phone: narrow, panes } = useSyncExternalStore(layout.subscribe, layout.get);
  const [scripts, setScripts] = useState<[typeof import("./changes.tsx"), typeof import("./thread.tsx")]>();
  const wanted = open && scripts === undefined;
  useEffect(() => {
    if (wanted) Promise.all([import("./changes.tsx"), import("./thread.tsx")]).then(setScripts, () => {});
  }, [wanted, status]);
  if (!open || !scripts) return null;
  const [{ Panel, Changes }, { given }] = scripts;
  if (!narrow) return <Panel sync={sync} thread={thread} given={given} />;
  return (
    <PhoneChanges panes={panes} project={project}>
      {(Title) => <Changes key={thread.id} sync={sync} thread={thread} given={given} Title={Title} />}
    </PhoneChanges>
  );
}

/**
 * The `…` overflow menu: crisp anchored pull-down menu grouped into Thread / Project / App across desktop, mobile
 * and Duo. On Duo with a native rail, items already promoted to the rail capsule (`Review changes`, `New thread`)
 * are omitted so `…` stays strictly overflow (Apple Duo HIG).
 */
export function Menu({
  sync,
  project,
  home,
  thread,
  defaultOpen,
  autoFocus,
}: Handover & {
  sync: Sync;
  /** The frame's project, and where a new thread is started: the same, unless the frame's was deleted. */
  project: Project;
  home: Project | undefined;
  thread: Thread | undefined;
}) {
  // Push starts with the menus, which are loaded as soon as the frame is there.
  useEffect(() => {
    start(sync).catch((error) => console.error("slk:", error));
  }, [sync]);
  const dark = useSyncExternalStore(appearance.subscribe, appearance.get) === "dark";
  const narrow = useNarrow();
  const railSide = useSyncExternalStore(railSideStore.subscribe, railSideStore.get);
  const railed = railSide !== null;
  const open = useSurface()?.kind === "more";
  useEffect(() => {
    if (defaultOpen) show({ kind: "more" });
  }, [defaultOpen]);
  useEffect(
    () => () => {
      if (surface.get()?.kind === "more") hide();
    },
    [],
  );
  // After "New thread" the keyboard is in the composer's field; after an entry that opens something else, there.
  const then = useRef<"composer" | "none" | "back">("back");
  const afterwards = () => {
    const next = then.current;
    then.current = "back";
    if (next === "composer") return composerField() ?? true;
    return next === "back" && !railed;
  };
  const pinned = thread?.pinned === true;
  const itemClass = narrow ? "min-h-[44px] text-[14.5px]" : undefined;
  const hasThreadGroup = thread !== undefined || !narrow;
  const hasProjectGroup = (!railed && home !== undefined) || !project.deleted;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) show({ kind: "more" });
        else if (surface.get()?.kind === "more") hide();
      }}
    >
      <DropdownMenuTrigger
        nativeButton={!railed}
        render={
          railed ? (
            // Invisible anchor beside the native Duo rail's `…`: at the foot of its column, or under it in the top band.
            <span
              aria-hidden="true"
              className={cn(
                "pointer-events-none fixed size-0 opacity-0",
                railSide === "top"
                  ? "top-[68px] left-[77px]"
                  : railSide === "left"
                    ? "bottom-[calc(env(safe-area-inset-bottom)+10px)] left-[calc(env(safe-area-inset-left)+8px)]"
                    : "right-[calc(env(safe-area-inset-right)+8px)] bottom-[calc(env(safe-area-inset-bottom)+10px)]",
              )}
            />
          ) : (
            <IconButton aria-label="Actions" autoFocus={autoFocus} className={moreClass}>
              <Ellipsis />
            </IconButton>
          )
        }
      />
      <DropdownMenuContent
        align={railed && railSide !== "right" ? "start" : "end"}
        side={railed && railSide !== "top" ? "top" : "bottom"}
        sideOffset={7}
        aria-label="Actions"
        className={cn(popup, "min-w-[244px]")}
        finalFocus={afterwards}
      >
        {thread && !railed && (
          <Item
            className={itemClass}
            onClick={() => {
              then.current = "none";
              hide();
              setPanel(true);
            }}
          >
            <FileDiff />
            Review changes
          </Item>
        )}
        {thread && (
          <Item
            className={itemClass}
            onClick={() => {
              then.current = "none";
              show({ kind: "prompts" });
            }}
          >
            <ListTree />
            Your prompts
          </Item>
        )}
        {!narrow && (
          <>
            <Item
              onClick={() => {
                then.current = "none";
                show({ kind: "palette" });
              }}
            >
              <Command />
              Commands
              <span className="ml-auto pl-[18px] text-[11.5px] text-hint">{withCommand("K")}</span>
            </Item>
            <Item
              onClick={() => {
                then.current = "none";
                show({ kind: "menu", search: true });
              }}
            >
              <Search />
              Search threads
            </Item>
          </>
        )}
        {thread && (
          <>
            <Item
              className={itemClass}
              onClick={() => {
                hide();
                void sync.updateThread(thread.id, { pinned: !pinned }).catch(console.error);
              }}
            >
              {pinned ? <PinOff /> : <Pin />}
              {pinned ? "Unpin thread" : "Pin thread"}
            </Item>
            <Item
              className={itemClass}
              onClick={() => {
                then.current = "none";
                show({ kind: "rename", thread });
              }}
            >
              <PenLine />
              Rename thread
            </Item>
          </>
        )}
        {hasThreadGroup && hasProjectGroup && <DropdownMenuSeparator className="mx-2 my-[5px] bg-line" />}
        {!railed && home && (
          <Item
            className={itemClass}
            onClick={() => {
              then.current = "composer";
              hide();
              go(`/project/${home.id}/new`);
            }}
          >
            <SquarePen />
            New thread
            {!narrow && <span className="ml-auto pl-[18px] text-[11.5px] text-hint">{withCommand("⇧O")}</span>}
          </Item>
        )}
        {/* A deleted project is kept for its threads, and changes no more. */}
        {!project.deleted && (
          <Item
            className={itemClass}
            onClick={() => {
              then.current = "none";
              show({ kind: "menu", search: false, issues: project.id });
            }}
          >
            <CircleDot />
            Issues
          </Item>
        )}
        {!project.deleted && (
          <Item
            className={itemClass}
            onClick={() => {
              then.current = "none";
              openPage(`/project/${project.id}/settings`);
            }}
          >
            <Settings2 />
            Project settings
          </Item>
        )}
        {(hasThreadGroup || hasProjectGroup) && <DropdownMenuSeparator className="mx-2 my-[5px] bg-line" />}
        <Item
          className={itemClass}
          onClick={() => {
            hide();
            appearance.toggle();
          }}
        >
          {dark ? <Sun /> : <Moon />}
          {dark ? "Light appearance" : "Dark appearance"}
        </Item>
        <Item
          className={itemClass}
          onClick={() => {
            then.current = "none";
            openPage("/settings");
          }}
        >
          <Settings />
          Settings
        </Item>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The project that a new thread is started in, as the button of a menu that chooses another one or adds one. */
export function ProjectPick({
  sync,
  project,
  className,
  children,
  defaultOpen,
  autoFocus,
}: Handover & { sync: Sync; project: Project; className: string; children: ReactNode }) {
  const projects = useSyncExternalStore(sync.projects.subscribe, sync.projects.get);
  const narrow = useNarrow();
  const itemClass = narrow ? "min-h-[44px] text-[14.5px]" : undefined;
  // The keyboard goes to the composer after a project was chosen, and to the dialog after "Add project".
  const adding = useRef(false);
  const afterwards = () => {
    if (!adding.current) return composerField() ?? true;
    adding.current = false;
    return false;
  };
  return (
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger
        render={
          <QuietButton aria-label={`Project: ${project.name}`} autoFocus={autoFocus} className={className}>
            {children}
          </QuietButton>
        }
      />
      <DropdownMenuContent align="center" sideOffset={7} className={popup} finalFocus={afterwards}>
        {projects
          .filter((other) => !other.deleted)
          .map((other) => (
            <Item
              key={other.id}
              className={cn(itemClass, other.id === project.id && "bg-soft font-[540]")}
              onClick={() => go(`/project/${other.id}/new`)}
            >
              <Mark name={other.name} className="text-mut" />
              <span className="truncate">{other.name}</span>
              {other.folderMissing && <span className="text-[12px] text-mut">folder missing</span>}
              {other.id === project.id && <Check className="ml-auto text-fg!" />}
            </Item>
          ))}
        <DropdownMenuSeparator className="mx-2 my-[5px] bg-line" />
        <Item
          className={itemClass}
          onClick={() => {
            adding.current = true;
            openPage("/projects/new");
          }}
        >
          <Plus />
          Add project
        </Item>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
