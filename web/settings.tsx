// Settings (docs/design/features.md, Settings): the providers, each connected by a key or a
// sign-in, the models of new threads and of the titles and the models offered, this device's appearance and
// notifications, and what slk is. Shown as a page of the main column, with sections headed like a thread document. A
// script of its own, which the menus load when Settings are first shown (web/pages.tsx).
import { Bell, BellOff, ExternalLink } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useState, useSyncExternalStore } from "react";
import type { Effort, Model, ModelChoice, ProviderState, Settings, SignInStep } from "../host/contract.ts";
import { appearance, type Choice } from "./appearance.ts";
import { TextButton } from "./controls.tsx";
import { Field, FormNote, TextField } from "./form.tsx";
import { type PushState, pushState, turnOff, turnOn } from "./push.ts";
import type { Sync } from "./sync.ts";

/** Where the README says how to make the Google client that the Google AI Ultra plan signs in with. */
const googleSteps = "https://github.com/hyprsh/slk#google-ai-ultra-sign-in";

const efforts: Record<Effort, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

// Quiet Apple HIG section kickers + calm grouped cards (preserving inline desktop/mobile forms).
const heading = "mb-2 ml-1 text-[12.5px] leading-[1.4] font-[560] text-mut";
const card = "overflow-hidden rounded-[14px] border border-line bg-card shadow-(--card-shadow)";
const list = `flex flex-col ${card}`;
const row = "border-line px-4 py-[13px] not-last:border-b";
const smallPill = "gap-[6px] rounded-full px-[12px] py-[5.5px] text-[12px] font-[520]";
const small = `${smallPill} bg-soft text-fg hover:bg-hover hover:text-fg`;
const select =
  "h-auto w-full min-w-0 rounded-[10px] border border-edge bg-faint px-3 py-[8.5px] text-[13.5px] leading-[1.5] focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:text-[16px]";

const key = (model: Model) => `${model.provider}/${model.id}`;

/** A section of Settings, under its heading, whose anchor is its name: `/settings#providers`. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section id={title.toLowerCase()} aria-labelledby={id} className="flex scroll-mt-4 flex-col">
      <h2 id={id} className={heading}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** What went wrong, under what it was about. */
function Problem({ text }: { text: string }) {
  return text ? (
    <FormNote role="alert" className="mt-0 wrap-anywhere">
      {text}
    </FormNote>
  ) : null;
}

/** Runs a request of a form, keeps what went wrong, and says whether it is under way. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setProblem("");
    try {
      await action();
      return true;
    } catch (error) {
      setProblem((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, problem, run, clear: () => setProblem("") };
}

/** How a provider is connected, in a few words. */
function stateOf(provider: ProviderState) {
  if (provider.signingIn) return provider.signingIn.error ? "The sign-in failed" : "Signing in…";
  if (provider.connection === "key") return "Connected by its key";
  if (provider.connection === "sign-in") return "Signed in";
  if (provider.connection === "environment") return `Connected by ${provider.env} of slk's environment`;
  return "Not connected";
}

/** The field of a key, which is checked by the provider before it is kept. */
function KeyForm({ sync, provider }: { sync: Sync; provider: ProviderState }) {
  const { busy, problem, run, clear } = useAction();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (await run(() => sync.saveKey(provider.id, String(new FormData(form).get("key"))))) form.reset();
  }
  return (
    <form className="flex flex-col gap-2" onSubmit={submit} onInput={clear}>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field
            label={provider.connection === "key" ? "Replace the API key" : "API key"}
            name="key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
            className="font-mono text-[13px] md:text-[13px]"
          />
        </div>
        <TextButton primary type="submit" disabled={busy} className="mb-[3px]">
          {busy ? "Checking…" : "Save key"}
        </TextButton>
      </div>
      <Problem text={problem} />
    </form>
  );
}

/** The Google client of the owner's own, which Google's sign-in needs: its ID and its secret. */
function ClientForm({ sync, provider }: { sync: Sync; provider: ProviderState }) {
  const [changing, setChanging] = useState(false);
  const { busy, problem, run, clear } = useAction();
  if (provider.client && !changing) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-mut">
        <span className="min-w-0 flex-1 truncate">
          Google client <code className="font-mono text-[12.5px] text-fg">{provider.client}</code>
        </span>
        <TextButton className={small} onClick={() => setChanging(true)}>
          Change
        </TextButton>
      </div>
    );
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const saved = await run(() => sync.saveClient(provider.id, String(fields.get("id")), String(fields.get("secret"))));
    if (saved) setChanging(false);
  }
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} onInput={clear}>
      <p className="text-[13px] leading-[1.55] text-pretty text-mut">
        Google lets each app sign in with a client of its own, and slk has none: create one in your Google Cloud
        project, then paste its ID and secret here.{" "}
        <a href={googleSteps} target="_blank" rel="noreferrer noopener" className="text-fg underline">
          How to create it
        </a>
      </p>
      <Field label="Client ID" name="id" autoComplete="off" spellCheck={false} required />
      <Field label="Client secret" name="secret" type="password" autoComplete="off" spellCheck={false} required />
      <Problem text={problem} />
      <div className="flex justify-end gap-[6px]">
        {changing && (
          <TextButton type="button" onClick={() => setChanging(false)}>
            Cancel
          </TextButton>
        )}
        <TextButton primary type="submit" disabled={busy}>
          Save client
        </TextButton>
      </div>
    </form>
  );
}

/**
 * The steps of a sign-in under way: the page to open, a code to enter there, or what to paste back from it, which is
 * what works on a phone. A page that sends the browser back to the Mac does not load on a phone: its address is pasted.
 */
function SignInSteps({ sync, provider, step }: { sync: Sync; provider: ProviderState; step: SignInStep }) {
  const { busy, problem, run, clear } = useAction();
  const back = step.paste !== null && /127\.0\.0\.1|localhost/.test(step.paste);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code"));
    await run(() => sync.signInCode(provider.id, code));
  }
  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      {step.code !== null && (
        <div>
          <p className="text-[13px] text-mut">Enter this code on the sign-in page:</p>
          <p className="mt-1 font-mono text-[22px] leading-[1.3] font-[560] tracking-[.06em] select-all">{step.code}</p>
        </div>
      )}
      {step.url !== null && (
        <p className="text-[13px] leading-[1.55]">
          <a
            href={step.url}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-[6px] font-[520] underline"
          >
            Open the sign-in page
            <ExternalLink className="size-[14px]" />
          </a>
          {step.instructions && <span className="block text-mut">{step.instructions}</span>}
        </p>
      )}
      {step.notes.map((note) => (
        <p key={note.text} className="text-[12.5px] leading-[1.55] text-mut">
          {note.url ? (
            <a href={note.url} target="_blank" rel="noreferrer noopener" className="underline">
              {note.text}
            </a>
          ) : (
            note.text
          )}
        </p>
      ))}
      {step.paste !== null && (
        <form className="flex flex-col gap-2" onSubmit={submit} onInput={clear}>
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field
                label={back ? "Paste the address of the page you end on" : "Paste the code the page shows"}
                name="code"
                placeholder={step.paste}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                required
                className="font-mono text-[13px] md:text-[13px]"
              />
            </div>
            <TextButton primary type="submit" disabled={busy} className="mb-[3px]">
              Continue
            </TextButton>
          </div>
          {back && (
            <FormNote className="mt-0">
              On this Mac the sign-in finishes by itself. On another device the last page does not load: copy its
              address and paste it here.
            </FormNote>
          )}
        </form>
      )}
      {step.progress && <p className="text-[13px] text-mut">{step.progress}</p>}
      <Problem text={step.error ?? problem} />
      <div className="flex justify-end gap-[6px]">
        <TextButton className={small} onClick={() => void sync.cancelSignIn(provider.id).catch(() => {})}>
          {step.error ? "Close" : "Cancel"}
        </TextButton>
        {step.error && (
          <TextButton primary className={smallPill} onClick={() => void sync.signIn(provider.id).catch(() => {})}>
            Try again
          </TextButton>
        )}
      </div>
    </div>
  );
}

/** What a provider can be connected with, and its sign-in under way. */
function ProviderPanel({ sync, provider }: { sync: Sync; provider: ProviderState }) {
  const { busy, problem, run } = useAction();
  const { signIn, signingIn } = provider;
  const stored = provider.connection === "key" || provider.connection === "sign-in";
  return (
    <div className="mt-3 flex flex-col gap-4">
      {provider.connection === "environment" && (
        <FormNote className="mt-0">
          A key saved here is used in place of {provider.env}, which only slk's environment can take away.
        </FormNote>
      )}
      {provider.key && <KeyForm sync={sync} provider={provider} />}
      {signIn && (
        <div className="flex flex-col gap-3">
          {signIn.client && <ClientForm sync={sync} provider={provider} />}
          {signIn.warning && (
            <p className="text-[13px] leading-[1.55] text-pretty text-(--caution)">{signIn.warning}</p>
          )}
          {signingIn ? (
            <SignInSteps sync={sync} provider={provider} step={signingIn} />
          ) : (
            <div className="flex justify-end">
              <TextButton
                primary={!provider.key}
                disabled={busy || (signIn.client && !provider.client)}
                onClick={() => void run(() => sync.signIn(provider.id))}
              >
                {signIn.label}
              </TextButton>
            </div>
          )}
        </div>
      )}
      <Problem text={problem} />
      {stored && (
        <div className="flex justify-end border-t border-line pt-3">
          <TextButton className="text-red hover:text-red" onClick={() => void run(() => sync.disconnect(provider.id))}>
            {provider.connection === "key" ? "Remove the key" : "Sign out"}
          </TextButton>
        </div>
      )}
    </div>
  );
}

function Providers({ sync, settings }: { sync: Sync; settings: Settings }) {
  const [open, setOpen] = useState<string>();
  return (
    <Section title="Providers">
      <ul className={list}>
        {settings.providers.map((provider) => {
          const shown = open === provider.id || provider.signingIn !== null;
          return (
            <li key={provider.id} className={row}>
              <div className="flex items-center gap-3">
                <span
                  aria-hidden
                  className={`size-[7px] shrink-0 rounded-full ${provider.connection ? "bg-pass" : "bg-edge"}`}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[14.5px] leading-[21px] font-[540]">{provider.name}</div>
                  <div className="truncate text-[13px] leading-[19px] text-mut">{stateOf(provider)}</div>
                </div>
                <TextButton
                  className={small}
                  aria-expanded={shown}
                  aria-label={`${provider.connection ? "Manage" : "Connect"} ${provider.name}`}
                  onClick={() => setOpen(shown ? undefined : provider.id)}
                >
                  {provider.connection ? "Manage" : "Connect"}
                </TextButton>
              </div>
              {shown && <ProviderPanel sync={sync} provider={provider} />}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** A choice of a model among those offered, by provider. */
function ModelSelect({
  label,
  models,
  value,
  first,
  change,
}: {
  label: string;
  models: readonly ModelChoice[];
  value: string;
  /** An entry before the models, whose value is "". */
  first?: string;
  change: (value: string) => void;
}) {
  const id = useId();
  const providers = [...new Set(models.map((model) => model.provider))];
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-[13px] leading-[1.5]">
        {label}
      </label>
      <select id={id} value={value} onChange={(event) => change(event.target.value)} className={`${select} mt-[6px]`}>
        {first !== undefined && <option value="">{first}</option>}
        {providers.map((provider) => (
          <optgroup key={provider} label={provider}>
            {models
              .filter((model) => model.provider === provider)
              .map((model) => (
                <option key={key(model)} value={key(model)}>
                  {model.name}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

/** Which models of a provider are offered: all of its, found by a search, each on or off. */
function Offered({ sync, provider }: { sync: Sync; provider: ProviderState }) {
  const [catalog, setCatalog] = useState<{ id: string; name: string }[]>();
  const [query, setQuery] = useState("");
  const { busy, problem, run } = useAction();
  useEffect(() => {
    sync.providerModels(provider.id).then(setCatalog, () => setCatalog([]));
  }, [sync, provider.id]);
  const offered = new Set(provider.offered);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (catalog ?? []).filter((model) =>
    words.every((word) => `${model.id} ${model.name}`.toLowerCase().includes(word)),
  );
  const toggle = (id: string, on: boolean) =>
    void run(() =>
      sync.updateSettings({
        offered: { provider: provider.id, models: on ? [...offered, id] : [...offered].filter((one) => one !== id) },
      }),
    );
  return (
    <div className="mt-3 flex flex-col gap-2">
      <TextField
        type="search"
        aria-label={`Search the models of ${provider.name}`}
        placeholder={`Search ${catalog?.length ?? ""} models`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="py-2 text-[13.5px] md:text-[13.5px]"
      />
      <ul className="max-h-[260px] overflow-y-auto rounded-[9px] border border-edge">
        {found.map((model) => (
          <li key={model.id} className="border-line not-last:border-b">
            <label className="flex cursor-pointer items-center gap-[10px] px-3 py-2 text-[13px] hover:bg-hover">
              <input
                type="checkbox"
                aria-label={model.name}
                // One change at a time: each sends the whole list, from what the host said last.
                disabled={busy}
                checked={offered.has(model.id)}
                onChange={(event) => toggle(model.id, event.target.checked)}
                className="size-[15px] accent-(--brand)"
              />
              <span className="min-w-0 flex-1 truncate">{model.name}</span>
              <span className="hidden truncate font-mono text-[11.5px] text-mut sm:block">{model.id}</span>
            </label>
          </li>
        ))}
        {catalog && found.length === 0 && <li className="px-3 py-2 text-[13px] text-mut">No model has these words.</li>}
      </ul>
      <Problem text={problem} />
      <div className="flex justify-end">
        <TextButton
          className={small}
          onClick={() => void run(() => sync.updateSettings({ offered: { provider: provider.id, models: null } }))}
        >
          Offer the usual ones
        </TextButton>
      </div>
    </div>
  );
}

function Models({ sync, settings }: { sync: Sync; settings: Settings }) {
  const models = useSyncExternalStore(sync.models.subscribe, sync.models.get);
  const [open, setOpen] = useState<string>();
  const { problem, run } = useAction();
  const connected = settings.providers.filter((provider) => provider.connection !== null);
  const find = (value: string) => models.find((model) => key(model) === value);
  const chosen = settings.defaultModel && models.find((model) => key(model) === key(settings.defaultModel!));
  const title = settings.titleModel && models.find((model) => key(model) === key(settings.titleModel!));
  const pick = (model: ModelChoice | undefined) => model && { provider: model.provider, id: model.id };
  return (
    <Section title="Models">
      {connected.length === 0 ? (
        <div className={`${card} px-4 py-[14px]`}>
          <p className="text-[13.5px] text-mut">Connect a provider to choose its models.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {models.length > 0 && (
            <div className={`${card} flex flex-col gap-4 p-4`}>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <ModelSelect
                  label="New threads"
                  models={models}
                  value={chosen ? key(chosen) : ""}
                  change={(value) => void run(() => sync.updateSettings({ defaultModel: pick(find(value)) }))}
                />
                <div>
                  <label htmlFor="settings-effort" className="block text-[13px] leading-[1.5]">
                    Effort
                  </label>
                  <select
                    id="settings-effort"
                    value={settings.effort}
                    onChange={(event) => void run(() => sync.updateSettings({ effort: event.target.value as Effort }))}
                    className={`${select} mt-[6px]`}
                  >
                    {(Object.keys(efforts) as Effort[])
                      .filter((effort) => chosen?.efforts.includes(effort) !== false || effort === settings.effort)
                      .map((effort) => (
                        <option key={effort} value={effort}>
                          {efforts[effort]}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <ModelSelect
                label="Titles"
                models={models}
                value={settings.titleAutomatic || !title ? "" : key(title)}
                first={`The cheapest of the new threads' provider${title && settings.titleAutomatic ? `: ${title.name}` : ""}`}
                change={(value) => void run(() => sync.updateSettings({ titleModel: pick(find(value)) ?? null }))}
              />
              <FormNote className="mt-[-8px]">A title is written once, after a thread's first reply.</FormNote>
            </div>
          )}
          <Problem text={problem} />
          <div>
            <div className="mb-2 ml-1 text-[12.5px] leading-[1.4] font-[560] text-mut">Models offered</div>
            <ul className={list}>
              {connected.map((provider) => (
                <li key={provider.id} className={row}>
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1 text-[14px] font-[520]">
                      {provider.name}
                      <span className="ml-2 text-[12.5px] font-normal text-mut">{provider.offered.length} offered</span>
                    </div>
                    <TextButton
                      className={small}
                      aria-expanded={open === provider.id}
                      aria-label={`Choose the models of ${provider.name}`}
                      onClick={() => setOpen(open === provider.id ? undefined : provider.id)}
                    >
                      Choose
                    </TextButton>
                  </div>
                  {open === provider.id && <Offered sync={sync} provider={provider} />}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Section>
  );
}

/** This device's appearance: the system's, or one for good. */
function Appearance() {
  const choice = useSyncExternalStore(appearance.subscribe, appearance.choice);
  return (
    <Section title="Appearance">
      <div className={`${card} p-4`}>
        <label htmlFor="settings-theme" className="block text-[13px] leading-[1.5]">
          Theme
        </label>
        <select
          id="settings-theme"
          value={choice}
          onChange={(event) => appearance.choose(event.target.value as Choice)}
          className={`${select} mt-[6px]`}
        >
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </div>
    </Section>
  );
}

/**
 * This device's notifications, on or off, or why there are none here. The host's key is asked for when Settings
 * open: iOS subscribes only straight after the tap, without a request between.
 */
function Notifications({ sync }: { sync: Sync }) {
  const [state, setState] = useState<PushState>();
  const [pushKey, setKey] = useState<string>();
  const { busy, problem, run } = useAction();
  useEffect(() => {
    pushState().then(setState, () => {});
  }, []);
  // The key, whenever push is off: also after it was turned off here.
  const off = state !== undefined && "on" in state && !state.on;
  useEffect(() => {
    if (off) sync.pushKey().then(setKey, () => {});
  }, [sync, off]);
  return (
    <Section title="Notifications">
      <div className={`${card} px-4 py-[14px]`}>
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-[13.5px] leading-[1.55] text-mut">
            {!state
              ? "…"
              : "unavailable" in state
                ? state.unavailable
                : state.on
                  ? "This device is told when a thread needs you or finishes."
                  : "This device is not told when a thread needs you or finishes."}
          </p>
          {state && "on" in state && (
            <TextButton
              primary={!state.on}
              disabled={busy || (!state.on && !pushKey)}
              className="rounded-full"
              onClick={() =>
                void run(async () => {
                  await (state.on ? turnOff(sync) : turnOn(sync, pushKey!));
                  setState(await pushState());
                })
              }
            >
              {state.on ? <BellOff /> : <Bell />}
              {state.on ? "Turn off" : "Turn on"}
            </TextButton>
          )}
        </div>
        {problem && (
          <div className="pt-2">
            <Problem text={problem} />
          </div>
        )}
      </div>
    </Section>
  );
}

/**
 * Which build the iOS app is, by the number TestFlight shows, and when it stops opening, as a text: TestFlight ends a
 * build after 90 days. The app names its build in the user agent, by the minute it was made in UTC (ios/build.sh); a
 * build of Xcode's own has another number and does not expire.
 */
function appBuild() {
  const made = / slkapp\/((\d{4})(\d\d)(\d\d)(\d\d)(\d\d))\b/.exec(navigator.userAgent);
  if (!made) return null;
  const [year, month, day, hour, minute] = made.slice(2).map(Number) as [number, number, number, number, number];
  const days = Math.ceil((Date.UTC(year, month - 1, day + 90, hour, minute) - Date.now()) / 86_400_000);
  return `Build ${made[1]} · ${days > 0 ? `Expires in ${days} ${days === 1 ? "day" : "days"}` : "Expired"}`;
}

function About({ settings }: { settings: Settings }) {
  const [build] = useState(appBuild);
  return (
    <Section title="About">
      <dl className={`${card} divide-y divide-line text-[13.5px] leading-[1.55]`}>
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <dt className="shrink-0 text-mut">Version</dt>
          <dd className="text-right font-mono text-[12.5px]">slk {settings.version}</dd>
        </div>
        {build && (
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <dt className="shrink-0 text-mut">iOS app</dt>
            <dd className="text-right">{build}</dd>
          </div>
        )}
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <dt className="shrink-0 text-mut">Data folder</dt>
          <dd className="text-right font-mono text-[12.5px] wrap-anywhere text-mut">{settings.home}</dd>
        </div>
      </dl>
    </Section>
  );
}

/** Settings, as their page holds them, at the section its address names once they are there. */
export default function SettingsBody({ sync }: { sync: Sync }) {
  const settings = useSyncExternalStore(sync.settings.subscribe, sync.settings.get);
  const shown = settings !== undefined;
  useEffect(() => {
    if (shown && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [shown]);
  if (!settings) return null;
  return (
    <div className="flex flex-col gap-6 text-left">
      <Providers sync={sync} settings={settings} />
      <Models sync={sync} settings={settings} />
      <Appearance />
      <Notifications sync={sync} />
      <About settings={settings} />
    </div>
  );
}
