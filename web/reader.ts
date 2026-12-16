// What the thread's document and the composer/header tell each other of the reader's place: whether the reader is away
// from the thread's end, where the waiting question is, and which prompt is currently in view.
import { createStore, type Store } from "./sync.ts";

/**
 * Where the card of the oldest question that waits is, from the view: its foot is in it, or the card is above or
 * below it. Nothing while no such card is drawn.
 */
export type QuestionPlace = "in" | "above" | "below" | undefined;

export type Reader = {
  /** Whether the reader is more than a little away from the end of the thread. */
  away: Store<boolean>;
  question: Store<QuestionPlace>;
  /** Zero-based index of the prompt currently in view (synced between the prompt rail and Your prompts menu). */
  prompt: Store<number>;
  /** Goes to the end, where the view then follows what is written. Nothing while no document is shown. */
  toEnd(): void;
  /** Goes to the card of the oldest question that waits, and puts the keyboard on its options. */
  toQuestion(): void;
  /** The document that is shown says how to go to its end and to its question. Returns what ends that. */
  show(document: { toEnd(): void; toQuestion(): void }): () => void;
  tell(place: { away: boolean; question: QuestionPlace; prompt?: number }): void;
};

export function createReader(): Reader {
  const away = createStore(false);
  const question = createStore<QuestionPlace>(undefined);
  const prompt = createStore(0);
  let shown: { toEnd(): void; toQuestion(): void } | undefined;
  return {
    away,
    question,
    prompt,
    toEnd: () => shown?.toEnd(),
    toQuestion: () => shown?.toQuestion(),
    show(document) {
      shown = document;
      return () => {
        if (shown !== document) return;
        shown = undefined;
        away.set(false);
        question.set(undefined);
        prompt.set(0);
      };
    },
    tell(place) {
      away.set(place.away);
      question.set(place.question);
      if (place.prompt !== undefined) prompt.set(place.prompt);
    },
  };
}
