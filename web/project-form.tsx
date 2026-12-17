// The form that creates a project or changes one: its name and its working folder, and for a project that exists what
// its threads may run without asking. The host says what is wrong with them, in the words of
// the design.
import { FolderOpen, X } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { Switch } from "@/ui/switch";
import type { Project } from "../host/contract.ts";
import { IconButton, TextButton } from "./controls.tsx";
import { Field, Form, FormButtons, FormNote } from "./form.tsx";
import type { Sync } from "./sync.ts";

export function ProjectForm({
  sync,
  project,
  done,
  cancel,
  className,
  notes,
  remove,
}: {
  sync: Sync;
  /** The project to change. Without it the form creates one. */
  project?: Project;
  /** Called once the project is created, with it, or changed. */
  done?: (created?: Project) => void;
  cancel: () => void;
  className?: string;
  /** Classes for the lines under the fields. */
  notes?: string;
  /** Asks to delete the project, which the form offers when it is given this. */
  remove?: () => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // What the form will change of the commands, once it is saved: "Allow all", and the commands taken out of the list.
  const [allowAll, setAllowAll] = useState(project?.allowAll === true);
  const [removed, setRemoved] = useState<string[]>([]);
  const allowed = project?.allowed.filter((command) => !removed.includes(command)) ?? [];
  const switchId = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name"));
    const folder = String(fields.get("folder"));
    setBusy(true);
    try {
      if (!project) {
        // Created first: `done?.(…)` would not evaluate its argument without a `done`.
        const created = await sync.createProject({ name, folder });
        done?.(created);
      } else {
        // Only what was changed: the host checks what it is given, and the folder of a project may be gone.
        const change = {
          ...(name.trim() !== project.name && { name }),
          ...(folder.trim() !== project.folder && { folder }),
          ...(allowAll !== project.allowAll && { allowAll }),
          ...(removed.length > 0 && { disallow: removed }),
        };
        if (Object.keys(change).length > 0) await sync.updateProject(project.id, change);
        done?.();
      }
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Form className={className} onSubmit={submit} onInput={() => setError("")}>
      <div className="flex flex-col gap-4 rounded-[14px] border border-line bg-card p-4 shadow-(--card-shadow)">
        <Field
          label="Project name"
          name="name"
          defaultValue={project?.name}
          placeholder="e.g. Field guide"
          maxLength={48}
          required
          autoFocus
        />
        <Field
          label="Working folder"
          name="folder"
          defaultValue={project?.folder}
          placeholder="~/Code/field-guide"
          required
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          icon={<FolderOpen />}
          className="pl-[37px] font-mono text-[13px] leading-[1.6] md:text-[13px]"
        />
        <FormNote className={notes}>
          {project
            ? "New threads in this project start in this folder."
            : "Every new thread in this project starts here. slk creates the folder if there is none."}
        </FormNote>
      </div>
      {project && (
        <fieldset className="mt-1 flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4 shadow-(--card-shadow)">
          <legend className="sr-only">Commands</legend>
          <div className="flex items-center gap-[10px]">
            <Switch id={switchId} size="sm" checked={allowAll} onCheckedChange={setAllowAll} />
            <label htmlFor={switchId} className="text-[13.5px] leading-[1.5] font-[520]">
              Allow all commands
            </label>
          </div>
          <FormNote className="mt-0">
            Every command runs in this project’s threads without asking. Files outside the folder still ask.
          </FormNote>
          <div className="border-t border-line pt-3">
            <h3 className="text-[13px] leading-[1.5] font-[520]">Commands allowed without asking</h3>
            {allowed.length === 0 ? (
              <FormNote className="mt-[6px]">None. “Always allow…” on a permission adds its command.</FormNote>
            ) : (
              <ul className="mt-2 max-h-[30dvh] overflow-auto rounded-[10px] border border-line bg-faint">
                {allowed.map((command) => (
                  <li
                    key={command}
                    className="flex items-center gap-2 border-line py-[5px] pr-[5px] pl-3 not-last:border-b"
                  >
                    <code title={command} className="min-w-0 flex-1 truncate font-mono text-[12.5px] leading-[1.6]">
                      {command}
                    </code>
                    <IconButton
                      type="button"
                      aria-label={`Remove ${command}`}
                      className="size-[27px] [&_svg:not([class*='size-'])]:size-[15px]"
                      onClick={() => setRemoved([...removed, command])}
                    >
                      <X />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </fieldset>
      )}
      {error && (
        <FormNote role="alert" className={notes}>
          {error}
        </FormNote>
      )}
      <FormButtons>
        {remove && (
          <TextButton type="button" onClick={remove} className="mr-auto rounded-full text-red hover:text-red">
            Delete project
          </TextButton>
        )}
        <TextButton type="button" onClick={cancel} className="rounded-full bg-soft px-[14px] text-fg hover:text-fg">
          Cancel
        </TextButton>
        <TextButton primary type="submit" disabled={busy} className="rounded-full px-[15px]">
          {project ? "Save changes" : "Create project"}
        </TextButton>
      </FormButtons>
    </Form>
  );
}
