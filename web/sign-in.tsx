// The sign-in screen, for a browser that did not come by the link slk prints: it takes the token of that link. The
// design has no such screen, so this one is made like its empty state.
import { type FormEvent, useState } from "react";
import { signIn } from "./client.ts";
import { TextButton } from "./controls.tsx";
import { Field, Form, FormButtons, FormNote } from "./form.tsx";
import { StartScreen, StartText } from "./start.tsx";

export function SignIn() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = String(new FormData(event.currentTarget).get("token")).trim();
    setBusy(true);
    // Signed in, this screen is gone.
    setError((await signIn(token).catch(() => "slk does not answer.")) ?? "");
    setBusy(false);
  }

  return (
    <StartScreen title="Sign in to slk">
      <StartText>Open the link slk printed when it started, or paste the token from the end of it.</StartText>
      <Form
        className="w-full rounded-[16px] border border-line bg-card p-5 text-left shadow-(--card-shadow)"
        onSubmit={submit}
        onInput={() => setError("")}
      >
        <Field label="Token" name="token" type="password" autoComplete="current-password" required autoFocus />
        {error && (
          <FormNote role="alert" className="-mt-[5px] leading-[1.55]">
            {error}
          </FormNote>
        )}
        <FormButtons>
          <TextButton primary type="submit" disabled={busy} className="rounded-full px-5">
            Sign in
          </TextButton>
        </FormButtons>
      </Form>
    </StartScreen>
  );
}
