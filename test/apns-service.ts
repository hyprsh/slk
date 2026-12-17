// A fake Apple Push Notification service for the tests: an HTTPS server on a local port that speaks HTTP/2 alone, as
// APNs does, takes requests as APNs does, checks their provider token (ES256, signed with the key it gave the host),
// their headers and their payload, records them, and answers with the status a test asks for. Its certificate is the
// fake push service's (test/push-service.ts), which the host trusts by NODE_EXTRA_CA_CERTS; the host sends to it in
// place of Apple's servers through SLK_TEST_APNS (host/main.ts).
import { generateKeyPairSync, type KeyObject, randomBytes, verify } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeCertificate } from "./push-service.ts";

export const teamId = "TESTTEAM01";
const topic = "sh.hypr.slk.ios";

/** A notification as the service took it: the headers that matter, the token's parts and the payload. */
export type ApnsReceived = {
  device: string;
  jwt: string;
  header: { alg: string; kid: string };
  claims: { iss: string; iat: number };
  pushType: string | null;
  priority: string | null;
  expiration: string | null;
  collapseId: string | null;
  payload: {
    aps: {
      alert?: { title: string; body: string };
      badge: number;
      sound?: string;
      "thread-id"?: string;
      "content-available"?: 1;
      category?: string;
    };
    thread?: string;
    ask?: number;
  };
};

/** What a push of a Live Activity holds in place of a notification's payload. */
export type LiveReceived = {
  aps: {
    timestamp: number;
    event: "start" | "update" | "end";
    "content-state": {
      title: string;
      line: string;
      waits: boolean;
      ask?: { id: number; text: string; whole: boolean };
    };
    "stale-date": number;
    "dismissal-date"?: number;
    attributes?: { thread: string; project: string; began: number };
    "attributes-type"?: string;
  };
};

/** The environment that has a host trust the service's certificate and send to `production` and `sandbox`. */
export const apnsEnvironment = (production: { origin: string }, sandbox = production) => ({
  NODE_EXTRA_CA_CERTS: makeCertificate().file,
  SLK_TEST_APNS: `${production.origin},${sandbox.origin}`,
});

/** A device token as the app gets it: 32 bytes in hex. */
export const deviceToken = () => randomBytes(32).toString("hex");

/**
 * Starts the service, with a key of its own, or the key of `like`: one key of Apple's is for both environments.
 * `install` writes the key and the config into a data folder as the owner
 * would; `answer` sets the answers the next notifications to a device token get, 200 after them; `received` holds what
 * it took, oldest first, and `refused` why it refused one.
 */
export function startApnsService(like?: { keyId: string; pair: { publicKey: KeyObject; privateKey: KeyObject } }) {
  const { cert, key } = makeCertificate();
  const keyId = like?.keyId ?? randomBytes(5).toString("hex").toUpperCase();
  const pair = like?.pair ?? generateKeyPairSync("ec", { namedCurve: "P-256" });
  const answers = new Map<string, { status: number; reason: string }[]>();
  const received: ApnsReceived[] = [];
  const refused: string[] = [];
  const arrived = new Set<() => void>();

  function check(request: Request, text: string): ApnsReceived {
    const device = /^\/3\/device\/([0-9a-f]+)$/.exec(new URL(request.url).pathname)?.[1];
    if (request.method !== "POST" || !device) throw new Error(`not a notification: ${request.method} ${request.url}`);
    const [, jwt] = /^bearer (\S+)$/.exec(request.headers.get("authorization") ?? "") ?? [];
    if (!jwt) throw new Error("no provider token");
    const [header, claims, signature] = jwt.split(".");
    const signed = Buffer.from(`${header}.${claims}`);
    if (
      !verify(
        "sha256",
        signed,
        { key: pair.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature!, "base64url"),
      )
    ) {
      throw new Error("the provider token's signature is wrong");
    }
    const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
    const live = request.headers.get("apns-push-type") === "liveactivity";
    if (request.headers.get("apns-topic") !== (live ? `${topic}.push-type.liveactivity` : topic))
      throw new Error(`the topic is ${request.headers.get("apns-topic")}`);
    return {
      device,
      jwt,
      header: decode(header!),
      claims: decode(claims!),
      pushType: request.headers.get("apns-push-type"),
      priority: request.headers.get("apns-priority"),
      expiration: request.headers.get("apns-expiration"),
      collapseId: request.headers.get("apns-collapse-id"),
      payload: JSON.parse(text),
    };
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert, key },
    // APNs speaks HTTP/2 alone.
    http2: true,
    http1: false,
    async fetch(request) {
      const text = await request.text();
      let taken: ApnsReceived;
      try {
        taken = check(request, text);
      } catch (error) {
        refused.push(String(error));
        return Response.json({ reason: "BadRequest" }, { status: 400 });
      }
      received.push(taken);
      for (const listener of arrived) listener();
      const answer = answers.get(taken.device)?.shift();
      return answer ? Response.json({ reason: answer.reason }, { status: answer.status }) : new Response(null);
    },
  });
  return {
    origin: `https://127.0.0.1:${server.port}`,
    keyId,
    pair,
    received,
    refused,
    /** Writes the key, `0600`, and the config into the data folder `home`, as the owner would. */
    install(home: string) {
      const folder = join(home, "apns");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
      writeFileSync(join(folder, `AuthKey_${keyId}.p8`), pem, { mode: 0o600 });
      writeFileSync(join(folder, "config.json"), JSON.stringify({ keyId, teamId, topic }));
      return pem.toString();
    },
    answer: (device: string, ...list: { status: number; reason: string }[]) => void answers.set(device, list),
    /** Waits until the service has taken `count` notifications in all. */
    until(count: number) {
      return new Promise<ApnsReceived[]>((resolve) => {
        const check = () => {
          if (received.length < count) return;
          arrived.delete(check);
          resolve(received);
        };
        arrived.add(check);
        check();
      });
    },
    stop: () => server.stop(true),
  };
}
