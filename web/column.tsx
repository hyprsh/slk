// The column of a page of the main column (web/pages.tsx, web/issue.tsx), where a thread has its document.
import { type ReactNode, useEffect, useRef } from "react";

const width = "mx-auto w-[min(712px,100%-2*clamp(24px,6cqw,78px))]";

/**
 * The page's column under its title, as the thread's document has them. The title takes the keyboard when the page
 * has no field to give it to, so that Tab goes on into the page. `under` is a line that belongs to the title, and
 * `foot` stays under the page, where a thread has its composer.
 */
export function Column({
  title,
  focus,
  under,
  foot,
  children,
}: {
  title: string;
  focus: boolean;
  under?: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus({ preventScroll: true });
  }, [focus]);
  const page = (
    <div
      className={`${foot ? "min-h-0 flex-1" : "h-full"} overflow-auto [mask-image:linear-gradient(transparent,#000_14px,#000_calc(100%-16px),transparent)]`}
    >
      {/* The foot keeps clear of the home indicator on the phone, where the frame does not. */}
      <div
        className={`${width} animate-[slide_0.2s_ease-out] pt-[clamp(14px,3.8vh,70px)] pb-[clamp(28px,6vh,56px)] @phone:pt-[17px] [@media(max-height:730px)]:pt-[14px] ${foot ? "" : "phone:pb-[calc(env(safe-area-inset-bottom)+28px)]"}`}
      >
        <h1
          ref={heading}
          tabIndex={-1}
          className={`${under ? "mb-[8px]" : "mb-[clamp(25px,3.5vh,34px)]"} font-serif text-[clamp(26px,3.7cqw,34px)] leading-[1.18] tracking-[-0.032em] text-pretty wrap-anywhere outline-0 @phone:text-[27px] @max-[410px]:text-[25px]!`}
        >
          {title}
        </h1>
        {under && <div className="mb-[clamp(22px,3vh,30px)]">{under}</div>}
        {children}
      </div>
    </div>
  );
  if (!foot) return page;
  return (
    <div className="flex h-full flex-col">
      {page}
      <footer
        className={`${width} flex shrink-0 items-center justify-between gap-2 pt-[8px] pb-[clamp(14px,2.4vh,26px)] phone:pb-[calc(env(safe-area-inset-bottom)+12px)]`}
      >
        {foot}
      </footer>
    </div>
  );
}
