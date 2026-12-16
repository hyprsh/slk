// The slk logo (web/logo.svg), drawn in the colour of the text around it.
import logo from "./logo.svg" with { type: "text" };
import { cn } from "cn";

export function Logo({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("block shrink-0 [&>svg]:size-full!", className)}
      dangerouslySetInnerHTML={{ __html: logo }}
    />
  );
}
