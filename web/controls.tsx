// The design's buttons and text field, on shadcn's components: the design's sizes, corners and states in place of the
// ones of shadcn's style, set here once.
import { cn } from "cn";
import type { ComponentProps } from "react";
import { Button } from "@/ui/button";

type ButtonProps = Omit<ComponentProps<typeof Button>, "className" | "variant" | "size"> & { className?: string };

/**
 * What every button of the design has: the text of what it is in, its corners and its focus ring, and no movement when
 * it is pressed.
 */
const plain =
  "h-auto rounded-[7px] border-0 text-[length:inherit] leading-[inherit] font-normal transition-[background-color,color] duration-[140ms] focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus focus-visible:outline-solid active:not-aria-[haspopup]:translate-y-0";
/** A button without a fill: its background shows under the pointer, and while what it opened is open. */
const quiet = "hover:bg-hover aria-expanded:bg-hover dark:hover:bg-hover";

/** A button without a fill, for whatever it holds. */
export function QuietButton({ className, ...props }: ButtonProps) {
  return <Button variant="ghost" className={cn(plain, quiet, className)} {...props} />;
}

/** A button that is an icon alone. It needs an `aria-label`. */
export function IconButton({ className, ...props }: ButtonProps) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn(plain, quiet, "size-[31px] text-mut [&_svg:not([class*='size-'])]:size-[17px]", className)}
      {...props}
    />
  );
}

/** A round button that is an icon alone, filled as the primary one is: the composer's. It needs an `aria-label`. */
export function RoundButton({ className, ...props }: ButtonProps) {
  return (
    <Button
      size="icon"
      className={cn(
        plain,
        "size-8 rounded-full hover:bg-primary hover:opacity-[.87] disabled:opacity-[.86] [&_svg]:stroke-[2.1] [&_svg:not([class*='size-'])]:size-[19px]",
        className,
      )}
      {...props}
    />
  );
}

/** A button with a text. The primary one is filled: it is the one that goes on. */
export function TextButton({ primary = false, className, ...props }: ButtonProps & { primary?: boolean }) {
  return (
    <Button
      variant={primary ? "default" : "ghost"}
      className={cn(
        plain,
        "gap-[9px] px-[13px] py-2 text-[13px] leading-[1.5] font-[480]",
        primary ? "hover:bg-primary hover:opacity-[.82]" : cn(quiet, "text-mut hover:text-mut"),
        className,
      )}
      {...props}
    />
  );
}

/** The line with the folder under the composer of a new thread, before the menus' script is there and after. */
export const placeClass = "mt-1 max-w-[85%] truncate text-center font-mono text-[11.5px] leading-[15px] text-mut";
