// What the design's menus share: an entry and the look of a menu. Part of the menus' script (web/menus.ts).
import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";
import { DropdownMenuItem } from "@/ui/dropdown-menu";

/** An entry of a menu of the design: an icon, then its text. */
export function Item({ className, ...props }: ComponentProps<typeof DropdownMenuItem>) {
  return (
    <DropdownMenuItem
      className={cn(
        "cursor-pointer gap-[10px] rounded-[10px] px-[11px] py-[8.5px] text-[13.5px] leading-[20px] font-normal [&_svg]:size-4 [&_svg]:text-mut focus:[&_svg]:text-mut",
        className,
      )}
      {...props}
    />
  );
}

/** The menus' own look, in place of shadcn's: crisp translucent surface aligned across desktop, mobile and Duo. */
export const popup =
  "w-auto max-w-[calc(100vw-24px)] min-w-[236px] rounded-[16px] border border-edge bg-[color-mix(in_srgb,var(--card)_96%,transparent)] p-[6px] shadow-(--popup-shadow) ring-0 backdrop-blur-[22px] backdrop-saturate-[140%] data-open:animate-slide dark:ring-0";

/** What a menu is given when it takes its button's place: whether the button was pressed, and whether the keyboard was at it. */
export type Handover = { defaultOpen: boolean; autoFocus: boolean };

/** What a list says that has nothing to list. */
export function Zero({ icon, text, children }: { icon?: ReactNode; text: string; children?: ReactNode }) {
  return (
    <div className="mt-[28px] flex flex-col items-center gap-[9px] py-[28px] text-center text-[13px] text-mut [&>svg]:size-[22px] [&>svg]:text-hint">
      {icon}
      <span>{text}</span>
      {children}
    </div>
  );
}
/** The button under it. */
export const zeroButton = "gap-[6px] px-[10px] py-[6px] text-[12px] font-[470] text-fg [&_svg]:size-[14px]";
