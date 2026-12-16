// The screen before there is anything to show: the logo, a heading in the serif face and what follows it, in a narrow
// column in the middle. The design's empty state, which the sign-in screen is made like.
import type { ReactNode } from "react";
import { Logo } from "./logo.tsx";

export function StartScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="@container flex h-dvh flex-col">
      <div className="flex min-h-0 flex-1 overflow-auto px-6 pt-9 pb-[9vh] text-center">
        <div className="m-auto flex w-[min(420px,100%)] flex-col items-center">
          <Logo className="size-[31px]" />
          <h1 className="mt-7 mb-3 font-serif text-[clamp(30px,4cqw,38px)] leading-[1.15] tracking-[-0.036em]">
            {title}
          </h1>
          {children}
        </div>
      </div>
    </main>
  );
}

/** The paragraph under the heading. */
export function StartText({ children }: { children: ReactNode }) {
  return <p className="mb-[26px] max-w-[360px] text-[15px] leading-[1.55] text-pretty text-mut">{children}</p>;
}
