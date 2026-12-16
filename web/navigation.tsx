// Moving around (docs/design/features.md, Navigation): the keys that open the logo's menu, the thread switcher and the
// palette, and the small dialogs: a thread's name and the question before a project is deleted. Part of the menus' script, which is loaded after the first paint
// (web/menus.ts), so no key works before it is there.
import { X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/ui/dialog";
import type { Project, Thread } from "../host/contract.ts";
import { address, leave, stay } from "./address.ts";
import { IconButton, TextButton } from "./controls.tsx";
import { Palette, Switcher } from "./finder.tsx";
import { FormNote, TextField } from "./form.tsx";
import { closeIf, hide, jumpToNext, mac, newThread, show, type Surface, surface, useSurface } from "./navigate.ts";
import { layout, panel, railContext, setPanel } from "./side.ts";
import type { Sync } from "./sync.ts";

/**
 * The keys of the design's Keys: ⌘K the palette, ⌘J the switcher, ⌥J the next thread that needs its user, ⌘⇧B the
 * logo's menu, ⌘⇧O a new thread; Ctrl in place of ⌘ off the Mac. The ones with ⌘ do not fire while a text field of
 * what is open has the keyboard, the switcher's, the palette's, the menu's search or a dialog's, where they would take
 * keys from what is typed; the composer's field takes them, as the design's does, since it is where the keyboard is
 * while a thread is read. ⌥J, which types a letter on the Mac, does not fire in any text field.
 */
function useKeys(sync: Sync, project: Project | undefined, thread: Thread | undefined) {
  useEffect(() => {
    function pressed(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      const typing =
        target?.matches("textarea, [contenteditable], input:not([type=radio], [type=checkbox], [type=button])") ===
        true;
      const open = surface.get()?.kind;
      const command = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const run = (action: () => void) => {
        event.preventDefault();
        action();
      };
      if (command && !event.altKey && !(typing && open)) {
        if (!event.shiftKey && event.code === "KeyK")
          run(() => (open === "palette" ? hide() : show({ kind: "palette" })));
        else if (!event.shiftKey && event.code === "KeyJ")
          run(() => (open === "switcher" ? hide() : show({ kind: "switcher" })));
        else if (event.shiftKey && event.code === "KeyB")
          run(() => (open === "menu" ? hide() : show({ kind: "menu", search: false })));
        else if (event.shiftKey && event.code === "KeyO" && project) run(() => newThread(project.id));
      } else if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !typing) {
        if (event.code === "KeyJ") run(() => jumpToNext(sync.threads.get(), thread?.id));
      }
    }
    addEventListener("keydown", pressed);
    return () => removeEventListener("keydown", pressed);
  }, [sync, project, thread]);
}

/** A small dialog of the design: its title and a button that closes it over what it holds. */
function Modal({ open, title, children }: { open: boolean; title: string; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={(open) => open || hide()}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[85dvh] w-[min(450px,94vw)] max-w-none flex-col gap-0 overflow-auto rounded-[17px] border border-edge bg-[color-mix(in_srgb,var(--card)_97%,transparent)] p-0 px-4 pb-4 text-[14px] shadow-(--popup-shadow) ring-0 backdrop-blur-[22px] backdrop-saturate-[140%] data-open:animate-slide sm:max-w-none dark:ring-0"
      >
        <div className="sticky top-0 z-10 -mx-4 flex items-center py-3 pr-3 pl-5">
          <DialogTitle className="text-[15px] leading-[1.5] font-[580]">{title}</DialogTitle>
          <DialogClose
            render={
              <IconButton aria-label="Close" className="ml-auto rounded-full">
                <X />
              </IconButton>
            }
          />
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** The design's "Rename thread": the title in a field, and Save. */
function Rename({ sync, thread, own }: { sync: Sync; thread: Thread; own: Surface }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await sync.updateThread(thread.id, { title: String(new FormData(event.currentTarget).get("title")) });
      closeIf(own);
    } catch (error) {
      setError((error as Error).message);
      setBusy(false);
    }
  }
  return (
    <form className="flex flex-col gap-3 px-1 pt-1" onSubmit={submit} onInput={() => setError("")}>
      <TextField name="title" aria-label="Thread name" defaultValue={thread.title} maxLength={200} autoFocus />
      {error && (
        <FormNote role="alert" className="mt-0 w-full">
          {error}
        </FormNote>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <TextButton type="button" onClick={hide} className="rounded-full bg-soft px-[14px] text-fg hover:text-fg">
          Cancel
        </TextButton>
        <TextButton primary type="submit" disabled={busy} className="rounded-full px-[16px]">
          Save
        </TextButton>
      </div>
    </form>
  );
}

/**
 * The question before a project is deleted (its settings' "Delete project", web/pages.tsx): its threads are archived,
 * and the project is kept for them.
 */
function DeleteProject({ sync, project, own }: { sync: Sync; project: Project; own: Surface }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The archived ones too: deleting the project keeps them from being restored.
  const count = sync.threads.get().filter((thread) => thread.project === project.id).length;
  async function remove() {
    setBusy(true);
    try {
      await sync.deleteProject(project.id);
      closeIf(own);
      // The project's settings and the frame of a new thread in it name a project that is gone: the start shows what
      // is there. A thread of it can still be read.
      const at = address.get().replace(/\/$/, "");
      if (at === `/project/${project.id}/settings` || at === `/project/${project.id}/new`) stay("/");
    } catch (error) {
      setError((error as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-4 px-[10px] pt-[6px] pb-[9px]">
      <p className="text-[13.5px] leading-[1.55] text-pretty">
        Delete {project.name}?{" "}
        {count === 0
          ? "It has no threads."
          : `Its ${count === 1 ? "thread is" : `${count} threads are`} kept in the archive and can be read there, but not restored.`}{" "}
        Its name and folder are free again. Nothing in the folder is deleted.
      </p>
      {error && (
        <FormNote role="alert" className="mt-0">
          {error}
        </FormNote>
      )}
      <footer className="flex justify-end gap-[6px]">
        {/* The keyboard is at Cancel: a second Enter does not delete. */}
        <TextButton
          type="button"
          autoFocus
          onClick={hide}
          className="rounded-full bg-soft px-[14px] text-fg hover:text-fg"
        >
          Cancel
        </TextButton>
        <TextButton
          primary
          type="button"
          disabled={busy}
          onClick={() => void remove()}
          className="rounded-full bg-red px-[15px] text-on hover:bg-red"
        >
          Delete project
        </TextButton>
      </footer>
    </div>
  );
}

/**
 * What the frame has once the menus are there: the keys, the switcher, the palette and the small dialogs. `project` is where
 * a new thread is started, the frame's unless it was deleted, and `thread` is the frame's.
 */
/**
 * Left-edge swipe back on compact phone / Duo closed / upright Duo:
 * - On a pushed sub-page (Settings, Project settings, New project): navigates back (`leave()`).
 * - On pushed Changes: closes Changes back to the thread.
 * - On a Thread with no menu/dialog open: opens the Threads Hub.
 */
function useEdgeSwipeBack() {
  useEffect(() => {
    let start: { id: number; x: number; y: number } | null = null;
    function onStart(event: TouchEvent) {
      start = null;
      const { phone, panes } = layout.get();
      if (!phone || panes || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      const leftInset = Number.parseFloat(getComputedStyle(document.body).paddingLeft) || 0;
      if (touch.clientX > leftInset + 24) return;
      start = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
    }
    function onCancel() {
      start = null;
    }
    function onEnd(event: TouchEvent) {
      const from = start;
      start = null;
      if (!from) return;
      const touch = [...event.changedTouches].find((item) => item.identifier === from.id);
      if (!touch) return;
      const dx = touch.clientX - from.x;
      const dy = Math.abs(touch.clientY - from.y);
      if (dx < 56 || dx < dy * 1.5) return;
      if (surface.get() !== null) return;
      if (railContext.get().page) leave();
      else if (panel.get()) setPanel(false);
      else show({ kind: "menu", search: false });
    }
    addEventListener("touchstart", onStart, { passive: true });
    addEventListener("touchcancel", onCancel, { passive: true });
    addEventListener("touchend", onEnd, { passive: true });
    return () => {
      removeEventListener("touchstart", onStart);
      removeEventListener("touchcancel", onCancel);
      removeEventListener("touchend", onEnd);
    };
  }, []);
}

export function Navigation({
  sync,
  project,
  thread,
}: {
  sync: Sync;
  project: Project | undefined;
  thread: Thread | undefined;
}) {
  useKeys(sync, project, thread);
  useEdgeSwipeBack();
  const open = useSurface();
  // A dialog keeps what it was opened for while it is open, also when the frame turns to something else.
  const [kept, setKept] = useState(open);
  if (open !== null && open !== kept) setKept(open);
  const last = open ?? kept;
  return (
    <>
      <Switcher sync={sync} open={open?.kind === "switcher"} thread={thread} />
      <Palette sync={sync} open={open?.kind === "palette"} project={project} thread={thread} />
      <Modal open={open?.kind === "rename"} title="Rename thread">
        {last?.kind === "rename" && <Rename sync={sync} thread={last.thread} own={last} />}
      </Modal>
      <Modal open={open?.kind === "delete-project"} title="Delete project">
        {last?.kind === "delete-project" && <DeleteProject sync={sync} project={last.project} own={last} />}
      </Modal>
    </>
  );
}
