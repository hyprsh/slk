// The pages of the main column: Settings, a new project and a project's settings, each at an
// address of its own (web/app.tsx) where a thread is shown, in the column and the type of the thread's document. Part
// of the menus' script; Settings' own script is loaded when they are first shown.
import { lazy, type ReactNode, Suspense, useEffect, useRef } from "react";
import type { Project } from "../host/contract.ts";
import { leave, stay } from "./address.ts";
import { composerField, show } from "./navigate.ts";
import { ProjectForm } from "./project-form.tsx";
import type { Sync } from "./sync.ts";

/** A page of the main column, by its address. */
export type Page = { kind: "settings" } | { kind: "new-project" } | { kind: "project"; project: Project };

/** Settings, a script of their own, loaded when they are first shown. */
const SettingsBody = lazy(() => import("./settings.tsx"));

/**
 * The page's column under its title, as the thread's document has them. The title takes the keyboard when the page
 * has no field to give it to, so that Tab goes on into the page.
 */
function Column({ title, focus, children }: { title: string; focus: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus({ preventScroll: true });
  }, [focus]);
  return (
    <div className="h-full overflow-auto [mask-image:linear-gradient(transparent,#000_14px,#000_calc(100%-16px),transparent)]">
      {/* The foot keeps clear of the home indicator on the phone, where the frame does not. */}
      <div className="mx-auto w-[min(712px,100%-2*clamp(24px,6cqw,78px))] animate-[slide_0.2s_ease-out] pt-[clamp(14px,3.8vh,70px)] pb-[clamp(28px,6vh,56px)] @phone:pt-[17px] phone:pb-[calc(env(safe-area-inset-bottom)+28px)] [@media(max-height:730px)]:pt-[14px]">
        <h1
          ref={heading}
          tabIndex={-1}
          className="mb-[clamp(25px,3.5vh,34px)] font-serif text-[clamp(26px,3.7cqw,34px)] leading-[1.18] tracking-[-0.032em] text-pretty outline-0 @phone:text-[27px] @max-[410px]:text-[25px]!"
        >
          {title}
        </h1>
        {children}
      </div>
    </div>
  );
}

/** The project form on a page: as wide as the column, which has the margins. */
const form = "p-0";

/**
 * A page, which begins anew at each address and each visit (web/app.tsx). What the host answers late goes nowhere once
 * the visit is over, also when the page was visited again meanwhile: a new project then stays where it is, and so does
 * a project that was saved.
 */
export function PageView({ sync, page, title }: { sync: Sync; page: Page; title: string }) {
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (
    <Column title={title} focus={page.kind === "settings"}>
      {page.kind === "settings" ? (
        <Suspense fallback={<p className="text-[13px] text-mut">Loading…</p>}>
          <SettingsBody sync={sync} />
        </Suspense>
      ) : page.kind === "new-project" ? (
        <ProjectForm
          sync={sync}
          className={form}
          cancel={leave}
          done={(created) => {
            if (!created || !here.current) return;
            // In the form's place: Back goes to where it was opened from.
            stay(`/project/${created.id}/new`);
            requestAnimationFrame(() => composerField()?.focus());
          }}
        />
      ) : (
        <ProjectForm
          sync={sync}
          project={page.project}
          className={form}
          cancel={leave}
          done={() => {
            if (here.current) leave();
          }}
          remove={() => show({ kind: "delete-project", project: page.project })}
        />
      )}
    </Column>
  );
}
