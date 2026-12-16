// A question of the agent's in a thread (the tool `ask_user`), as the design's "Focus thread" has it: the card with the
// question in the serif face, its options as a group of radio buttons, each with a title and a line, and "Confirm
// choice"; once it is answered, the one line it collapses to, "You chose: …", which opens the options, read-only, with
// the chosen one marked. An answer is final: there is no "Change answer". What was asked and
// how it was answered are the thread's own entries (web/transcript.ts); the card shows them, and sends the answer.
// The first paint of a thread does not need it, so it is a script of its own, loaded with the first question shown.
//
// What the model wrote is drawn as plain text, with its invisible characters marked, as on a permission's card.
import { ArrowRight, Check, ChevronRight, UserRound } from "lucide-react";
import {
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { TextButton } from "./controls.tsx";
import type { Call } from "./transcript.ts";

/**
 * What the card needs of the thread's document, which gives it: what sends the answer, what keeps the card in its
 * place in the view while it changes (web/activity.tsx), and how a text of the model's is drawn (web/permission.tsx).
 * Given, and not imported, so that this script holds the card alone.
 */
export type Given = {
  call: Call;
  send(question: number, answer: { option: number }): Promise<unknown>;
  pin(element: Element): () => void;
  Shown(props: { text: string }): ReactNode;
};

/**
 * The card of a call that asked a question. While it waits: the question and its options, of which the first is
 * chosen, as in the design, and "Confirm choice". Arrow keys move between the options, and Enter confirms. After it:
 * one line with the question and the answer, which opens the options.
 */
export const QuestionCard = memo(function QuestionCard({ call, send, pin, Shown }: Given) {
  const question = call.question!;
  const { ask, answer } = question;
  const [chosen, setChosen] = useState(0);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const card = useRef<HTMLElement>(null);
  const id = useId();
  const waiting = answer === undefined && call.state === "waiting";

  // The keyboard stays with the card when it changes, also by an answer from another device or a stop, when it was in
  // it and nothing else has it now: what had it may be gone. A card that nobody was in takes the keyboard from nowhere,
  // as a new one never does. A change the reader made in the card keeps the card where it was in the view.
  const held = useRef(false);
  const settle = useRef<() => void>(undefined);
  function keep() {
    settle.current = card.current ? pin(card.current) : undefined;
  }
  useLayoutEffect(() => {
    settle.current?.();
    settle.current = undefined;
    const now = document.activeElement;
    if (!held.current || !(now === document.body || card.current?.contains(now))) return;
    card.current?.querySelector<HTMLElement>("button, input:checked")?.focus();
  }, [waiting, open]);
  const holds = {
    onFocus: () => {
      held.current = true;
    },
    onBlur: (event: FocusEvent) => {
      held.current = card.current?.contains(event.relatedTarget as Node | null) === true;
    },
  };

  async function confirm(event?: FormEvent) {
    event?.preventDefault();
    if (sending) return;
    setSending(true);
    setProblem("");
    keep();
    try {
      await send(question.id, { option: chosen });
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setSending(false);
    }
  }
  // Enter on an option confirms it, as it does in a form in every browser.
  function pressed(event: KeyboardEvent) {
    if (event.key !== "Enter" || (event.target as HTMLElement).tagName !== "INPUT") return;
    event.preventDefault();
    void confirm();
  }

  if (!waiting) {
    const option = answer?.option ?? undefined;
    const [said, words] =
      answer === undefined
        ? ["Not answered", "· The reply was stopped first"]
        : option === undefined
          ? ["You answered:", answer.text ?? ""]
          : ["You chose:", ask.options[option]?.title ?? ""];
    return (
      <section ref={card} className="record" data-question={answer ? "answered" : "unanswered"} {...holds}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => {
            keep();
            setOpen(!open);
          }}
        >
          <UserRound />
          <span className="words">
            <span>
              <Shown text={ask.question} />
            </span>
            <span className={option === undefined && answer ? "typed" : undefined}>
              <b>{said}</b> <Shown text={words} />
            </span>
          </span>
          <ChevronRight />
        </button>
        {open && (
          <ul id={id} className="earlier" aria-label="Options">
            {ask.options.map((one, index) => (
              <li key={index} data-chosen={index === option}>
                {index === option ? <Check aria-label="Chosen" /> : <span />}
                <span>
                  <Shown text={one.title} />
                  {one.description !== "" && (
                    <small>
                      <Shown text={one.description} />
                    </small>
                  )}
                </span>
              </li>
            ))}
            {answer?.text != null && (
              <li data-chosen>
                <Check aria-label="Chosen" />
                <span className="typed">
                  <Shown text={answer.text} />
                </span>
              </li>
            )}
          </ul>
        )}
      </section>
    );
  }
  return (
    <section ref={card} className="question" data-question="waiting" {...holds}>
      <form onSubmit={confirm} onKeyDown={pressed}>
        <fieldset>
          <legend>
            <Shown text={ask.question} />
          </legend>
          <div className="options">
            {ask.options.map((one, index) => (
              <label key={index} data-chosen={index === chosen}>
                <input type="radio" name={id} checked={index === chosen} onChange={() => setChosen(index)} />
                <span>
                  <strong>
                    <Shown text={one.title} />
                  </strong>
                  {one.description !== "" && (
                    <small>
                      <Shown text={one.description} />
                    </small>
                  )}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {problem && (
          <p role="alert" className="problem">
            {problem}
          </p>
        )}
        <div className="foot">
          <TextButton
            primary
            type="submit"
            disabled={sending}
            className="rounded-full px-[15px] hover:opacity-[.87] [&_svg:not([class*='size-'])]:size-[15px] @phone:h-[42px] @phone:w-full @phone:text-[14px] @phone:font-[520] @phone:[&_svg]:hidden"
          >
            Confirm choice <ArrowRight />
          </TextButton>
        </div>
      </form>
    </section>
  );
});
