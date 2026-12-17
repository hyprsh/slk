// Push from the host (docs/architecture.md): the host's keys, the devices' subscriptions, and a
// notification to each device when a thread starts needing its user, by Web Push and by APNs to the slk app on iOS.
// Nothing of it runs while the host starts: the keys, the subscriptions and APNs's config are read when they are first
// needed, and a notification is sent beside the engine's work, which never waits for it.
import { encryptNotification, vapidHeaders } from "@block65/webcrypto-web-push";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ApnsDevice,
  PermissionAsk,
  PermissionDecision,
  PushDevice,
  QuestionAnswer,
  QuestionAsk,
} from "./contract.ts";
import type { Engine } from "./engine.ts";
import { failureTitles } from "./failure-titles.ts";
import { type Need, needs } from "./inbox.ts";
import { createLive, type LiveToken } from "./live.ts";
import { log, logError, short } from "./log.ts";
import { asks, showable, wants } from "./showable.ts";

/**
 * The push services the host sends to, by the end of their host names: Apple's, Google's (Chrome, Edge on Android),
 * Mozilla's and Microsoft's (Edge on Windows). A subscription is an address its browser chose, which the host then
 * sends to: only these, over HTTPS on the standard port, so that no client can have the host send elsewhere.
 */
const services = ["push.apple.com", "fcm.googleapis.com", "push.services.mozilla.com", "notify.windows.com"];

/**
 * How long a subscription is new: Google's push service can answer 410 for one that was made seconds ago, so
 * that answer does not remove it until it has taken a push or is this old.
 */
const newFor = 5 * 60_000;
/** How long a VAPID token is used for a push service: Apple asks that it is not made anew more than once an hour. */
const tokenFor = 60 * 60_000;
/** How long a push service keeps a notification for a device it cannot reach, in seconds. */
const keptFor = 24 * 60 * 60;
/** How long the host waits for a push service. */
const timeout = 30_000;
/** The subject of the host's VAPID tokens: where a push service can find who sends. */
const subject = "https://github.com/hyprsh/slk";

/** APNs's servers, by the environment an app's build was signed for: TestFlight's is production. */
const apnsServers = { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };
/** How long a provider token of APNs is used: Apple refuses one older than an hour, and a new one within 20 minutes. */
const providerTokenFor = 50 * 60_000;

type Keys = { subject: string; publicKey: string; privateKey: string };

/** A subscription as the host keeps it: when it was made, and whether it has taken a push. */
type Subscription = PushDevice & { added: number; accepted: boolean };

/**
 * What a notification is of: a thread that started needing its user, as it was then, with what of it the notification
 * says. A copy, made where the row is read: the compiler warns of the engine's rows passed on.
 */
type Started = { id: string; project: string; title: string; failure: string; need: Need };

/**
 * What a notification of the app can be answered with, for a permission or a question: `ask` is the id of its entry,
 * and `category` the buttons the app has for it (ios/Sources/SlkApp.swift): `permission` (Allow and Decline), `decline`
 * (alone) or `question-<n>` (its n options). `shown` is what it asks, under the reason.
 */
type Answerable = { ask: number; category: string; shown: string };

const failed = (text: string) => logError(`push: ${text}`);

/**
 * Writes a file of the data folder that only its owner can read, whole or not at all. With node:fs, because Bun.write
 * ignores `mode`.
 */
function writeSecret(path: string, text: string) {
  writeFileSync(`${path}.new`, text, { mode: 0o600 });
  renameSync(`${path}.new`, path);
}

/** What the owner gives for APNs, in `apns/` of the data folder, with the key it names. */
type ApnsConfig = { keyId: string; teamId: string; topic: string; key: CryptoKey };
/** A device of the app as the host keeps it: when it was given first. */
type AppDevice = ApnsDevice & { added: number };

/**
 * APNs for the host whose data folder is `home` (docs/architecture.md): the devices of the slk app, and notifications to them, over
 * HTTP/2 with a provider token signed by the owner's key. `servers` are the tests' in place of Apple's
 * (SLK_TEST_APNS, see host/main.ts). Without the key and the config it sends nothing, and says so once.
 */
function createApns(home: string, servers: { production: string; sandbox: string }) {
  const folder = join(home, "apns");
  const devicesFile = join(home, "apns-devices.json");
  let devices: Map<string, AppDevice> | undefined;
  /** The config, `null` when there is none, read once. */
  let config: Promise<ApnsConfig | null> | undefined;
  let providerToken: { value: Promise<string>; made: number } | undefined;

  async function readConfig(): Promise<ApnsConfig | null> {
    const file = join(folder, "config.json");
    if (!existsSync(file)) {
      failed(`APNs is off: there is no ${file}`);
      return null;
    }
    try {
      const given = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      const { keyId, teamId, topic } = given;
      if (typeof keyId !== "string" || !/^[A-Z0-9]{10}$/.test(keyId)) throw new Error("its keyId is not a key's id");
      if (typeof teamId !== "string" || !/^[A-Z0-9]{10}$/.test(teamId))
        throw new Error("its teamId is not a team's id");
      if (typeof topic !== "string" || !/^[\w.-]+$/.test(topic)) throw new Error("its topic is not an app's id");
      const keyFile = join(folder, `AuthKey_${keyId}.p8`);
      if (!existsSync(keyFile)) throw new Error(`there is no ${keyFile}`);
      // The key as Apple gives it: PKCS #8, in PEM.
      const pem = readFileSync(keyFile, "utf8").replace(/-----[A-Z ]+-----|\s/g, "");
      const algorithm = { name: "ECDSA", namedCurve: "P-256" };
      const key = await crypto.subtle.importKey("pkcs8", Buffer.from(pem, "base64"), algorithm, false, ["sign"]);
      return { keyId, teamId, topic, key };
    } catch (error) {
      // Not what the key's file holds: WebCrypto's messages do not name it.
      failed(`APNs is off: ${file}: ${(error as Error).message}`);
      return null;
    }
  }
  const loadConfig = () => (config ??= readConfig());

  function stored(): Map<string, AppDevice> {
    if (devices) return devices;
    // Read whole before it is kept: a file that cannot be read is not written over with less.
    const list = existsSync(devicesFile) ? (JSON.parse(readFileSync(devicesFile, "utf8")) as AppDevice[]) : [];
    devices = new Map();
    for (const one of list) {
      devices.set(String(one.token), {
        token: String(one.token),
        environment: one.environment === "sandbox" ? "sandbox" : "production",
        added: Number(one.added),
      });
    }
    return devices;
  }
  const save = () => writeSecret(devicesFile, JSON.stringify([...stored().values()]));

  /**
   * The provider token (ES256, as a JSON Web Token): one for 50 minutes, then a new one, also for the notifications
   * that are sent at once.
   */
  function bearer(config: ApnsConfig) {
    if (providerToken && Date.now() - providerToken.made < providerTokenFor) return providerToken.value;
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const signed = `${part({ alg: "ES256", kid: config.keyId })}.${part({ iss: config.teamId, iat: Math.floor(Date.now() / 1000) })}`;
    // WebCrypto's signature of ECDSA is the two numbers side by side, as a JSON Web Token has it.
    const algorithm = { name: "ECDSA", hash: "SHA-256" };
    const value = crypto.subtle
      .sign(algorithm, config.key, Buffer.from(signed))
      .then((signature) => `${signed}.${Buffer.from(signature).toString("base64url")}`);
    providerToken = { value, made: Date.now() };
    return value;
  }

  /**
   * Sends `payload` to one device, with `headers`. Returns `gone` when APNs says the device token is no longer valid.
   * The log has what APNs answered to `what`, with the device token's last 6 characters alone. What else goes wrong,
   * the next notification tries again.
   */
  async function deliver(
    config: ApnsConfig,
    one: Pick<AppDevice, "token" | "environment">,
    payload: string,
    headers: Record<string, string>,
    what: string,
  ) {
    const topic =
      headers["apns-push-type"] === "liveactivity" ? `${config.topic}.push-type.liveactivity` : config.topic;
    const named = short(one.token);
    let status: number;
    let text: string;
    try {
      const response = await fetch(`${servers[one.environment]}/3/device/${one.token}`, {
        method: "POST",
        // APNs speaks HTTP/2 alone, which Bun's fetch speaks when asked to.
        protocol: "http2",
        headers: new Headers({
          ...headers,
          authorization: `bearer ${await bearer(config)}`,
          "apns-topic": topic,
        }),
        body: payload,
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      failed(`${what}: APNs did not answer for ${named} (${(error as Error).name})`);
      return false;
    }
    if (status === 200) {
      log(`push: ${what}: APNs took it for ${named}`);
      return true;
    }
    const reason = /"reason"\s*:\s*"(\w+)"/.exec(text)?.[1] ?? "";
    const said = `${what}: APNs answered ${status}${reason ? ` ${reason}` : ""} for ${named}`;
    if (status === 410 || reason === "BadDeviceToken" || reason === "Unregistered") {
      failed(`${said}: the ${headers["apns-push-type"] === "liveactivity" ? "token" : "device"} is removed`);
      return "gone";
    }
    failed(said);
    return false;
  }

  /** Sends `payload`, which is `what`, to every device, and forgets those that APNs says are gone. */
  async function send(what: string, payload: object, headers: Record<string, string>) {
    const all = [...stored().values()];
    if (all.length === 0) return;
    const config = await loadConfig();
    if (!config) return;
    const text = JSON.stringify(payload);
    const results = await Promise.all(all.map((one) => deliver(config, one, text, headers, what)));
    let changed = false;
    for (const [index, result] of results.entries()) {
      const one = all[index]!;
      if (result !== "gone" || stored().get(one.token) !== one) continue;
      stored().delete(one.token);
      changed = true;
    }
    if (changed) save();
  }

  return {
    /** Sends a Live Activity's event to its token (host/live.ts). */
    async live(to: LiveToken, payload: string, headers: Record<string, string>, what: string) {
      const config = await loadConfig();
      return config !== null && deliver(config, to, payload, headers, what);
    },

    /** Whether there is a device to send to. */
    any: () => stored().size > 0,

    /** Keeps a device. One that the host has keeps when it was given first. */
    subscribe(device: ApnsDevice) {
      void loadConfig();
      const old = stored().get(device.token);
      if (old?.environment === device.environment) return;
      stored().set(device.token, { token: device.token, environment: device.environment, added: Date.now() });
      save();
      log(`push: the device ${short(device.token)} was added`);
    },

    /**
     * A notification of `thread`, which a tap opens (`thread` beside `aps`): a newer one of the same thread replaces it
     * (the collapse id), and APNs keeps it 24 hours for a device it cannot reach. With `answerable` it has buttons.
     * When the thread has `ended`, it wakes the app too, which ends the Live Activity if the host could not.
     */
    alert(
      thread: string,
      title: string,
      why: string,
      badge: number,
      answerable: Answerable | undefined,
      ended: boolean,
    ) {
      const body = answerable?.shown ? `${why}\n${answerable.shown}` : why;
      const aps = {
        alert: { title, body },
        badge,
        sound: "default",
        "thread-id": thread,
        "content-available": ended ? 1 : undefined,
      };
      return send(
        `notification of thread ${thread}`,
        answerable ? { aps: { ...aps, category: answerable.category }, thread, ask: answerable.ask } : { aps, thread },
        {
          "apns-push-type": "alert",
          "apns-priority": "10",
          "apns-expiration": String(Math.floor(Date.now() / 1000) + keptFor),
          "apns-collapse-id": thread,
        },
      );
    },

    /**
     * Wakes the app at the end of `thread`, and shows nothing: APNs wants the low priority for it, and iOS may hold it back. Not kept for a
     * device APNs cannot reach, as `badge`.
     */
    wake(thread: string) {
      return send(
        `wake-up for the end of thread ${thread}`,
        { aps: { "content-available": 1 } },
        { "apns-push-type": "background", "apns-priority": "5", "apns-expiration": "0" },
      );
    },

    /**
     * The badge alone, when it changed without a notification: an `alert` push, which is APNs's type for a badge, at
     * the priority of what needs no action now. Not kept for a device APNs cannot reach (`apns-expiration` 0): APNs
     * keeps one push of an app for it, and this one would take the place of a notification it has not shown yet.
     */
    badge(badge: number) {
      return send(
        `badge ${badge}`,
        { aps: { badge } },
        { "apns-push-type": "alert", "apns-priority": "5", "apns-expiration": "0" },
      );
    },
  };
}

/**
 * Push for the host whose data folder is `home`. `tests` are the origins of the tests' push services, which are
 * known services too (SLK_TEST_PUSH, see host/main.ts), and `apnsTests` those of the tests' APNs, production's and the
 * sandbox's, in place of Apple's (SLK_TEST_APNS). `live` are the tests' times of the Live Activities (SLK_TEST_LIVE).
 */
export function createPush(
  home: string,
  tests: readonly string[],
  apnsTests: readonly string[],
  live?: { begins: number; every: number },
) {
  const apns = createApns(
    home,
    apnsTests.length === 2 ? { production: apnsTests[0]!, sandbox: apnsTests[1]! } : apnsServers,
  );
  let visible: (thread: string) => boolean;
  const activities = createLive(join(home, "apns-live.json"), apns.live, writeSecret, apns.wake, live);
  const keysFile = join(home, "push-keys.json");
  const subscriptionsFile = join(home, "push-subscriptions.json");
  let keys: Promise<Keys> | undefined;
  let subscriptions: Map<string, Subscription> | undefined;
  /** A VAPID token for each push service, by its origin, and when it was made. */
  const tokens = new Map<string, { header: Promise<string>; made: number }>();

  /** The host's VAPID keys (RFC 8292): made on the first use and kept in the data folder. */
  async function makeKeys(): Promise<Keys> {
    if (existsSync(keysFile)) {
      const stored = JSON.parse(readFileSync(keysFile, "utf8")) as Keys;
      return {
        subject: String(stored.subject),
        publicKey: String(stored.publicKey),
        privateKey: String(stored.privateKey),
      };
    }
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const { d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
    // The public key as a browser takes it: the uncompressed point, in URL-safe base64.
    const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
    const made: Keys = { subject, publicKey, privateKey: d! };
    writeFileSync(keysFile, JSON.stringify(made), { mode: 0o600, flag: "wx" });
    return made;
  }
  const loadKeys = () => (keys ??= makeKeys());

  /** The subscriptions, by address, read from the data folder the first time. */
  function stored(): Map<string, Subscription> {
    if (subscriptions) return subscriptions;
    subscriptions = new Map();
    const list = existsSync(subscriptionsFile)
      ? (JSON.parse(readFileSync(subscriptionsFile, "utf8")) as Subscription[])
      : [];
    for (const one of list) {
      subscriptions.set(String(one.endpoint), {
        endpoint: String(one.endpoint),
        p256dh: String(one.p256dh),
        auth: String(one.auth),
        origin: String(one.origin),
        device: String(one.device),
        added: Number(one.added),
        accepted: one.accepted === true,
      });
    }
    return subscriptions;
  }
  const save = () => writeSecret(subscriptionsFile, JSON.stringify([...stored().values()]));

  /** The `Authorization` of a request to the push service at `service`: one token for an hour, then a new one. */
  function token(service: string) {
    const kept = tokens.get(service);
    if (kept && Date.now() - kept.made < tokenFor) return kept.header;
    const made = {
      header: (async () => {
        const { headers } = await vapidHeaders(
          { endpoint: service, expirationTime: null, keys: { p256dh: "", auth: "" } },
          await loadKeys(),
        );
        return headers.authorization;
      })(),
      made: Date.now(),
    };
    tokens.set(service, made);
    // A token that could not be made is made again next time.
    made.header.catch(() => tokens.get(service) === made && tokens.delete(service));
    return made.header;
  }

  /**
   * Sends `payload`, a notification of `thread`, to one subscription. Returns whether the push service took it, or
   * `gone` when it says the subscription no longer exists. The log has its answer. What else goes wrong, the next
   * notification tries again.
   */
  async function deliver(one: Subscription, payload: string, thread: string): Promise<boolean | "gone"> {
    const url = new URL(one.endpoint);
    const what = `notification of thread ${thread}`;
    let status: number;
    let text: string;
    try {
      const body = await encryptNotification(
        { endpoint: one.endpoint, expirationTime: null, keys: { p256dh: one.p256dh, auth: one.auth } },
        new TextEncoder().encode(payload),
      );
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: await token(url.origin),
          TTL: String(keptFor),
          Urgency: "high",
          // A push service keeps one notification of a thread for a device it cannot reach: the newest.
          Topic: `thread-${thread}`,
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
        },
        body,
        // A push service's redirect is not followed: it could lead anywhere.
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      // Not the message: it can name the address, which is the device's secret.
      failed(`${what}: ${url.host} did not answer (${(error as Error).name})`);
      return false;
    }
    if (status >= 200 && status < 300) {
      log(`push: ${what}: ${url.host} took it`);
      return true;
    }
    // Apple says why in a word, as `{"reason":"BadJwtToken"}`. Nothing else of an answer is logged.
    const reason = /"reason"\s*:\s*"(\w+)"/.exec(text)?.[1];
    const said = `${what}: ${url.host} answered ${status}${reason ? ` ${reason}` : ""}`;
    if (status !== 404 && status !== 410) {
      failed(said);
      return false;
    }
    if (!one.accepted && Date.now() - one.added < newFor) {
      failed(`${said} for a new subscription, which is kept`);
      return false;
    }
    failed(`${said}: the subscription is removed`);
    return "gone";
  }

  /** What a notification says of why a thread needs its user, and what the app can answer it with. */
  async function why(engine: Engine, thread: Started): Promise<{ body: string; answerable?: Answerable }> {
    if (thread.need === "unread") return { body: "Finished" };
    if (thread.need === "failed") return { body: `Failed: ${thread.failure}` };
    // The row says that something waits, and its entry, among the newest, what: the newest that has no answer.
    const newest = (await engine.entries(thread.id, { order: "descending" }, 30)).items;
    if (thread.need === "answer") {
      const answered = newest
        .filter((entry) => entry.kind === "slk.answer")
        .map((entry) => (entry.data as QuestionAnswer).question);
      const entry = newest.find(({ kind, id }) => kind === "slk.question" && !answered.includes(id));
      const body = "Asks you a question";
      if (!entry) return { body };
      const { question, options } = entry.data as QuestionAsk;
      // With its description, which the model is told the user chose too.
      const choices = options.map(({ title, description }) =>
        description === "" ? title : `${title}: ${description}`,
      );
      const shown = [question, ...choices.map((choice, index) => `${index + 1}. ${choice}`)].join("\n");
      // A choice of two lines could pass for two.
      if (!showable(shown) || choices.some((choice) => choice.includes("\n"))) return { body };
      return { body, answerable: { ask: entry.id, category: `question-${options.length}`, shown } };
    }
    const decided = newest
      .filter((entry) => entry.kind === "slk.decision")
      .map((entry) => (entry.data as PermissionDecision).permission);
    const entry = newest.find(({ kind, id }) => kind === "slk.permission" && !decided.includes(id));
    if (!entry) return { body: "Wants your permission" };
    const asked = entry.data as PermissionAsk;
    const { text, whole } = asks(asked);
    return {
      body: wants[asked.tool],
      answerable: { ask: entry.id, category: whole ? "permission" : "decline", shown: text },
    };
  }

  const titleOf = (engine: Engine, thread: Started) => {
    const project = engine.projects().find(({ id }) => id === thread.project);
    return `${project?.name ?? "slk"} · ${thread.title || "New thread"}`;
  };

  /**
   * Sends a notification of `thread` to every device: by Web Push the declarative form, which the service worker
   * shows in browsers that hand it over, and by APNs to the slk app. It carries the project and the title, why, where
   * the thread is, and the number of threads that need the user. To the app also what is asked, when it can be shown
   * whole, which is answered from the notification; and nothing else of the thread.
   */
  async function notify(engine: Engine, thread: Started, badge: number) {
    const devices = [...stored().values()];
    if (devices.length === 0 && !apns.any()) return;
    const title = titleOf(engine, thread);
    const { body, answerable } = await why(engine, thread);
    const tag = `thread-${thread.id}`;
    // APNs on its own: web push's subscriptions do not wait for it.
    apns
      .alert(thread.id, title, body, badge, answerable, thread.need === "unread" || thread.need === "failed")
      .catch((error) => failed(`APNs failed: ${(error as Error).message}`));
    const results = await Promise.all(
      devices.map((one) => {
        const notification = { title, body, navigate: `${one.origin}/thread/${thread.id}`, tag, renotify: true };
        return deliver(one, JSON.stringify({ web_push: 8030, notification, app_badge: badge }), thread.id);
      }),
    );
    let changed = false;
    for (const [index, result] of results.entries()) {
      const one = devices[index]!;
      if (stored().get(one.endpoint) !== one) continue;
      if (result === "gone") stored().delete(one.endpoint);
      else if (result && !one.accepted) one.accepted = true;
      else continue;
      changed = true;
    }
    if (changed) save();
  }

  return {
    /** The host's public key, which a browser subscribes with. */
    publicKey: async () => (await loadKeys()).publicKey,

    /** Whether `endpoint` is the address of a push service the host sends to. */
    known(endpoint: string) {
      if (!URL.canParse(endpoint)) return false;
      const url = new URL(endpoint);
      if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
      if (tests.includes(url.origin)) return true;
      return url.port === "" && services.some((name) => url.hostname === name || url.hostname.endsWith(`.${name}`));
    },

    /** Keeps a device's subscription. One that the host has, with the same keys, keeps its age and whether it took a push. */
    subscribe(device: PushDevice) {
      const old = stored().get(device.endpoint);
      // The same one, as a page posts it when it starts: changed in place, so that a push under way still counts.
      if (old !== undefined && old.p256dh === device.p256dh && old.auth === device.auth) {
        old.origin = device.origin;
        old.device = device.device;
        return save();
      }
      stored().set(device.endpoint, {
        endpoint: device.endpoint,
        p256dh: device.p256dh,
        auth: device.auth,
        origin: device.origin,
        device: device.device,
        added: Date.now(),
        accepted: false,
      });
      save();
      log(`push: a browser's subscription at ${new URL(device.endpoint).host} was added`);
    },

    unsubscribe(endpoint: string) {
      if (!stored().delete(endpoint)) return;
      save();
      log(`push: a browser's subscription at ${new URL(endpoint).host} was removed`);
    },

    /** Keeps a device of the slk app, for APNs. */
    subscribeApns: (device: ApnsDevice) => apns.subscribe(device),

    /** Keeps a token for the Live Activities of the app. */
    takeLive: (token: LiveToken) => activities.take(token),

    /**
     * Follows the engine's threads: a thread that starts needing its user, for a reason it did not have before (it
     * waits, it failed, or it finished and is unread), gets a notification, unless a visible page shows it (`shown`).
     * Nothing for the needs that are there when this begins, nor again for a need that stays. The badge of the slk
     * app follows the number of threads that need the user: a change of it without a notification is sent alone.
     */
    follow(engine: Engine, shown: (thread: string) => boolean) {
      visible = shown;
      activities.follow(engine, shown);
      const all = () => [...engine.threads(), ...engine.threads({ archived: true })];
      // What each thread needed at the last change, and whether it was unread: a thread that is restored from the
      // archive needs its user for its unread reply again, which is not a new need.
      const had = new Map<string, { needs: Need[]; unread: boolean }>();
      // The badge APNs was last given, or would have been: the number when this begins.
      let told = 0;
      // Its ids by destructuring, here and below: the compiler warns of `.id` read of the engine's rows, which it
      // takes for pi-ai's models.
      for (const thread of all()) {
        const { id } = thread;
        const now = needs(thread);
        had.set(id, { needs: now, unread: thread.unread });
        if (now.length > 0) told += 1;
      }
      engine.subscribe(() => {
        const threads = all();
        const started: Started[] = [];
        let badge = 0;
        for (const thread of threads) {
          const { id } = thread;
          const now = needs(thread);
          const before = had.get(id) ?? { needs: [], unread: false };
          had.set(id, { needs: now, unread: thread.unread });
          if (now.length > 0) badge += 1;
          const need = now.find((one) => !before.needs.includes(one) && !(one === "unread" && before.unread));
          if (need === undefined || shown(id)) continue;
          const failed = thread.failure ? failureTitles[thread.failure.kind] : "";
          started.push({
            id,
            project: String(thread.project),
            title: String(thread.title),
            failure: failed.replaceAll("{provider}", String(thread.failure?.provider || "the provider")),
            need,
          });
        }
        for (const thread of started) {
          notify(engine, thread, badge).catch((error) => failed(`a notification failed: ${(error as Error).message}`));
        }
        if (started.length === 0 && badge !== told) {
          apns.badge(badge).catch((error) => failed(`APNs failed: ${(error as Error).message}`));
        }
        told = badge;
      });
    },

    /**
     * After an answer from a notification of the app: what still waits in the thread gets one of its own, since the
     * thread's need stays. Not when a visible page shows the thread, as for every notification.
     */
    async stillWaits(engine: Engine, thread: string) {
      const all = [...engine.threads(), ...engine.threads({ archived: true })];
      const row = all.find(({ id }) => id === thread);
      const need = row && needs(row)[0];
      if (!row || (need !== "permission" && need !== "answer") || visible(thread)) return;
      const one = { id: thread, project: String(row.project), title: String(row.title), failure: "", need };
      const { body, answerable } = await why(engine, one);
      const badge = all.filter((other) => needs(other).length > 0).length;
      await apns.alert(thread, titleOf(engine, one), body, badge, answerable, false);
    },
  };
}

export type Push = ReturnType<typeof createPush>;
