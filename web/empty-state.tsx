// What a signed-in browser shows while there is no project: the design's empty state, and its form for the first one.
import { FolderPlus } from "lucide-react";
import { useState } from "react";
import { TextButton } from "./controls.tsx";
import { ProjectForm } from "./project-form.tsx";
import { StartScreen, StartText } from "./start.tsx";
import type { Sync } from "./sync.ts";

export function EmptyState({ sync }: { sync: Sync }) {
  const [adding, setAdding] = useState(false);
  if (adding) {
    return (
      <StartScreen title="Add a project">
        {/* Once the project is there, the frame takes the place of this screen. */}
        <ProjectForm
          sync={sync}
          cancel={() => setAdding(false)}
          className="mt-4 w-full"
          notes="-mt-[5px] leading-[1.55]"
        />
      </StartScreen>
    );
  }
  return (
    <StartScreen title="Where should we start?">
      <StartText>
        Choose a working folder once. Every thread in the project starts there with its own conversation.
      </StartText>
      <TextButton
        primary
        onClick={() => setAdding(true)}
        className="gap-[10px] rounded-full px-[19px] py-[10px] font-[500] hover:opacity-[.86] [&_svg:not([class*='size-'])]:size-[15px]"
      >
        <FolderPlus />
        Add your first project
      </TextButton>
    </StartScreen>
  );
}
