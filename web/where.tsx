// Where a new thread works, under the composer that starts it: in the project's folder, or in a worktree of its own,
// whose branch and folder the host names after the first words of the prompt. Part of the menus' script.
import { cn } from "cn";
import { ChevronDown, Folder, GitBranch } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import type { NewWorktree, Project } from "../host/contract.ts";
import { placeClass, QuietButton } from "./controls.tsx";
import { popup } from "./entries.tsx";
import { composerField } from "./navigate.ts";
import type { Sync } from "./sync.ts";

const option =
  "cursor-pointer flex-col items-start gap-0 rounded-[10px] py-[8.5px] pr-9 pl-[11px] text-[13.5px] leading-[20px] font-normal aria-checked:bg-soft phone:min-h-[44px] phone:py-2.5 phone:text-[14.5px] [&_svg]:size-[15px]! [&_svg]:stroke-2 [&>[data-slot$=indicator]]:right-[11px] [&>strong]:font-normal aria-checked:[&>strong]:font-[540] [&>small]:text-[12px] [&>small]:leading-[17px] [&>small]:text-mut data-disabled:opacity-100 data-disabled:[&>strong]:opacity-50";

export function Where({
  sync,
  project,
  field,
  own,
  choose,
  creating,
  choice,
}: {
  sync: Sync;
  project: Project;
  /** The composer's field, whose text the worktree is named after. */
  field: RefObject<HTMLElement | null>;
  /** Whether a worktree of the thread's own is chosen. */
  own: boolean;
  choose: (own: boolean) => void;
  /** Whether the thread is being created, with the worktree. */
  creating: boolean;
  /** The choice of the project, which is beside this one. */
  choice: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  /** What the host last said the worktree would be, `null` for none, and whether the prompt had a word to name it. */
  const [offer, setOffer] = useState<{ of: string; tree: NewWorktree | null; named: boolean }>();
  // Asked only while somebody looks at the choice or has chosen a worktree, and again after the prompt changed. Not
  // while it is created: its own names are then taken.
  const asking = (open || own) && !creating;
  useEffect(() => {
    const element = field.current;
    if (!asking || !element) return;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      const mine = ++last;
      const prompt = (element.textContent ?? "").slice(0, 1000);
      sync.worktree(project.id, prompt).then(
        (tree) => mine === last && setOffer({ of: project.id, tree, named: prompt.trim() !== "" }),
        // Without a connection nothing can be started either, which the composer says.
        () => {},
      );
    };
    ask();
    const changes = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(ask, 250);
    });
    changes.observe(element, { characterData: true, childList: true, subtree: true });
    return () => {
      last = -1;
      clearTimeout(timer);
      changes.disconnect();
    };
  }, [asking, sync, project.id, field]);
  const known = offer?.of === project.id ? offer : undefined;
  const none = known?.tree === null;
  const tree = known?.named ? known.tree : undefined;
  return (
    <>
      <div className="flex max-w-full items-center justify-center">
        {choice}
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger
            render={
              <QuietButton
                disabled={creating}
                aria-label={`Works in: ${own ? "New worktree" : "Project folder"}`}
                className="tap shrink-0 gap-[7px] px-[10px] py-[5px] text-[13px] leading-[1.5] text-mut aria-expanded:text-fg [&_svg:not([class*='size-'])]:size-[15px]"
              >
                {own ? <GitBranch /> : <Folder />}
                {own ? "New worktree" : "Project folder"}
                <ChevronDown className="size-[13px]" />
              </QuietButton>
            }
          />
          <DropdownMenuContent
            align="center"
            sideOffset={7}
            aria-label="Where the thread works"
            className={cn(popup, "w-[min(296px,calc(100vw-24px))]")}
            finalFocus={() => composerField() ?? true}
          >
            <DropdownMenuRadioGroup
              value={own ? "own" : "shared"}
              onValueChange={(value) => choose(value === "own")}
              className="flex flex-col gap-[2px]"
            >
              <DropdownMenuRadioItem value="shared" closeOnClick className={option}>
                <strong>Project folder</strong>
                <small>With the files as they are now</small>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="own" closeOnClick disabled={none} className={option}>
                <strong>New worktree</strong>
                <small>{none ? "Needs a Git repository with a commit" : "The last commit, on a new branch"}</small>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {own ? (
        // Cut at its start: what tells it from the project's folder is at the end.
        <p title={tree?.folder} className={`${placeClass} [direction:rtl]`}>
          <bdi dir="ltr">{tree?.folder ?? `${project.folder}-…`}</bdi>
        </p>
      ) : (
        <p className={placeClass}>{project.folder}</p>
      )}
      {own && (
        <p className="mt-[5px] max-w-[85%] text-center text-[12px] leading-[17px] text-pretty text-mut">
          {/* This is read out, and not the branch, which changes with every word of the prompt. */}
          <span role="status">
            {creating
              ? "Creating the worktree…"
              : none
                ? "This folder can have no worktree: it needs a Git repository with a commit."
                : ""}
          </span>
          {!creating && !none && (
            <>
              {tree ? (
                <>
                  <GitBranch className="mr-[4px] inline size-[12.5px] align-[-2px]" />
                  <span className="font-mono text-[11.5px] text-fg">{tree.branch}</span>
                </>
              ) : (
                "A branch named after the prompt"
              )}
              {known?.tree?.from ? `, from the last commit on ${known.tree.from}. ` : ", from the last commit. "}
              Uncommitted changes are not in it.
            </>
          )}
        </p>
      )}
    </>
  );
}
