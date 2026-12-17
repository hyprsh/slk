// The iOS app's native rail (ios/): ordered per Apple's iPhone Duo HIG — primary navigation at top
// (Back or Threads sidebar toggle with inbox dot), then a vertical gap and the prioritized action capsule
// (Review changes, New thread, and `…` overflow). Loaded only where the app's message handler is present.
import { inbox } from "../host/inbox.ts";
import { leave } from "./address.ts";
import { appearance, type Choice } from "./appearance.ts";
import { hide, newThread, show, surface } from "./navigate.ts";
import { app, layout, pane, panel, railContext, setPane, setPanel } from "./side.ts";
import type { Sync } from "./sync.ts";

/** What the native Duo rail shows. */
export type RailState = {
  sub: boolean;
  panes: boolean;
  hubOpen: boolean;
  changesOpen: boolean;
  hasThread: boolean;
  hasDiffs: boolean;
  moreOpen: boolean;
  needsYou: number;
  unread: number;
};

/** Tells the app what the rail shows, and the chosen appearance, which the app's own parts take too. */
export function startRail(
  sync: Sync,
  handler: { postMessage(message: { rail: RailState; appearance: Choice }): void },
) {
  let said = "";
  const say = () => {
    const { needsYou, unread } = inbox(sync.threads.get());
    const { panes } = layout.get();
    const open = surface.get();
    const { hasThread, hasDiffs, page } = railContext.get();
    const changesOpen = hasThread && panel.get();
    const hubOpen = panes ? pane.get() : open?.kind === "menu";
    const modalOpen =
      open?.kind === "rename" ||
      open?.kind === "delete-project" ||
      open?.kind === "palette" ||
      open?.kind === "switcher";
    const sub = page || modalOpen || (!panes && (changesOpen || hubOpen));
    const rail: RailState = {
      sub,
      panes,
      hubOpen,
      changesOpen,
      hasThread,
      hasDiffs,
      moreOpen: open?.kind === "more",
      needsYou,
      unread,
    };
    const told = { rail, appearance: appearance.choice() };
    const text = JSON.stringify(told);
    if (text === said) return;
    said = text;
    handler.postMessage(told);
  };
  sync.threads.subscribe(say);
  surface.subscribe(say);
  panel.subscribe(say);
  pane.subscribe(say);
  layout.subscribe(say);
  railContext.subscribe(say);
  appearance.subscribe(say);
  say();
  (app.slkApp ??= {}).railAction = (action: string) => {
    const { panes } = layout.get();
    if (action === "back") {
      if (surface.get() !== null) hide();
      else if (!panes && panel.get()) setPanel(false);
      else leave();
    } else if (action === "menu") {
      if (panes) setPane(!pane.get());
      else if (surface.get()?.kind === "menu") hide();
      else {
        setPanel(false);
        show({ kind: "menu", search: false });
      }
    } else if (action === "changes") {
      if (panel.get()) setPanel(false);
      else {
        hide();
        setPanel(true);
      }
    } else if (action === "new") {
      const homeId = railContext.get().homeId;
      if (homeId) {
        setPanel(false);
        newThread(homeId);
      }
    } else if (action === "more") {
      if (surface.get()?.kind === "more") hide();
      else show({ kind: "more" });
    } else if (action === "close") {
      hide();
      setPanel(false);
    }
  };
}
