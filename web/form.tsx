// The parts of the design's forms: labelled fields under one another, a note, what went wrong, and the buttons.
import { cn } from "cn";
import { type ComponentProps, type ReactNode, useId } from "react";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";

/**
 * A text field. On a touch device its text is 16 px, whatever the class says: iOS zooms the page when a field with
 * smaller text takes the focus.
 */
export function TextField({ className, ...props }: ComponentProps<typeof Input>) {
  return (
    <Input
      className={cn(
        "h-auto rounded-[9px] border-edge bg-transparent px-3 py-[10px] text-[14px] leading-[1.5] focus-visible:border-hint focus-visible:ring-hover md:text-[14px] pointer-coarse:text-[16px]!",
        className,
      )}
      {...props}
    />
  );
}

export function Form({ className, ...props }: ComponentProps<"form">) {
  return <form className={cn("flex flex-col gap-4 px-[10px] pt-[6px] pb-[9px] text-left", className)} {...props} />;
}

/** A text field under its label. `icon` is drawn inside the field, at its start. */
export function Field({
  label,
  icon,
  ...props
}: ComponentProps<typeof TextField> & { label: string; icon?: ReactNode }) {
  const id = useId();
  return (
    <div>
      <Label htmlFor={id} className="block text-[13px] leading-[1.5]">
        {label}
      </Label>
      <div className="relative mt-[6px] [&>svg]:pointer-events-none [&>svg]:absolute [&>svg]:top-1/2 [&>svg]:left-3 [&>svg]:size-[17px] [&>svg]:-translate-y-1/2 [&>svg]:text-mut">
        {icon}
        <TextField id={id} {...props} />
      </div>
    </div>
  );
}

/** A line under the fields: what they are for, or, as an `alert`, what went wrong. */
export function FormNote({ className, ...props }: ComponentProps<"p">) {
  return (
    <p className={cn("-mt-2 text-[12.5px]", props.role === "alert" ? "text-red" : "text-mut", className)} {...props} />
  );
}

export function FormButtons({ children }: { children: ReactNode }) {
  return <footer className="mt-[7px] flex justify-end gap-[6px]">{children}</footer>;
}
