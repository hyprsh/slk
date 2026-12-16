// A project's mark, which the design draws beside its name: in the rail of the logo's menu, in the switcher, the
// palette and the chooser of a new thread's project. The first letter of the name (docs/design/features.md, Projects).
import { cn } from "cn";

export function Mark({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-[17px] shrink-0 place-items-center rounded-[5px] border-[1.5px] border-current text-[10px] leading-none font-[650] tracking-normal",
        className,
      )}
    >
      {[...name.trim()][0]?.toLocaleUpperCase()}
    </span>
  );
}
