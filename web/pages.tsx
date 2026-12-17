// The pages of the main column: Settings, a new project, a project's settings and an issue, each at an
// address of its own (web/app.tsx) where a thread is shown, in the column and the type of the thread's document. Part
// of the menus' script; the scripts of Settings and of an issue are loaded when they are first shown.
import { lazy, Suspense, useEffect, useRef } from "react";
import type { Project } from "../host/contract.ts";
import { leave, stay } from "./address.ts";
import { Column } from "./column.tsx";
import { composerField, show } from "./navigate.ts";
import { ProjectForm } from "./project-form.tsx";
import type { Sync } from "./sync.ts";

/** A page of the main column, by its address. */
export type Page =
  | { kind: "settings" }
  | { kind: "new-project" }
  | { kind: "project"; project: Project }
  | { kind: "issue"; project: Project; number: number };

/** Settings, a script of their own, loaded when they are first shown. */
const SettingsBody = lazy(() => import("./settings.tsx"));
/** An issue, a script of its own too. */
const Issue = lazy(() => import("./issue.tsx"));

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
  if (page.kind === "issue") {
    const { project, number } = page;
    return (
      <Suspense
        fallback={
          <Column title={title} focus={false}>
            <p className="text-[13px] text-mut">Loading…</p>
          </Column>
        }
      >
        <Issue sync={sync} project={project} number={number} />
      </Suspense>
    );
  }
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
