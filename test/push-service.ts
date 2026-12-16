// A fake push service for the tests: an HTTPS server on a local port that takes Web Push requests as Apple's and
// Google's do, checks their VAPID token (RFC 8292), decrypts their payload (RFC 8291) with the keys of the
// subscriptions the tests made, records them, and answers with the status a test asks for. Its certificate is made for
// the run and given to the host as NODE_EXTRA_CA_CERTS, so the host speaks HTTPS to it as to a real one; only its
// origin is on the host's list of push services, through SLK_TEST_PUSH (host/main.ts).
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A certificate for 127.0.0.1, made once for all the services of a run: the fake APNs's too (test/apns-service.ts). */
let certificate: { cert: string; key: string; file: string } | undefined;
export function makeCertificate() {
  if (certificate) return certificate;
  const folder = mkdtempSync(join(tmpdir(), "slk-push-"));
  const file = join(folder, "cert.pem");
  const key = join(folder, "key.pem");
  const made = Bun.spawnSync(
    [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      key,
      "-out",
      file,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stderr: "pipe" },
  );
  if (made.exitCode !== 0) throw new Error(`openssl failed: ${made.stderr.toString()}`);
  certificate = { cert: readFileSync(file, "utf8"), key: readFileSync(key, "utf8"), file };
  return certificate;
}

/** The environment that has a host trust the services' certificate and send to these `services`. */
export const pushEnvironment = (...services: { origin: string }[]) => ({
  NODE_EXTRA_CA_CERTS: makeCertificate().file,
  SLK_TEST_PUSH: services.map((service) => service.origin).join(","),
});

/** A push as the service took it: the VAPID token and the payload, decrypted, with the headers that matter. */
export type Received = {
  endpoint: string;
  token: string;
  /** The `k=` of the `Authorization`: the host's public key. */
  key: string;
  /** The token's claims. */
  claims: { aud: string; exp: number; sub: string };
  ttl: string;
  urgency: string | null;
  topic: string | null;
  /** The payload, as the browser would decrypt it. */
  text: string;
  payload: {
    web_push: number;
    notification: { title: string; body: string; navigate: string; tag: string; renotify: boolean };
    app_badge: number;
  };
};

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** Decrypts an `aes128gcm` body (RFC 8188, RFC 8291) for the subscription with these keys. */
function decrypt(body: Buffer, keys: { ecdh: ReturnType<typeof createECDH>; auth: Buffer }) {
  const salt = body.subarray(0, 16);
  const idLength = body[20]!;
  const serverPublic = body.subarray(21, 21 + idLength);
  const clientPublic = keys.ecdh.getPublicKey();
  const shared = keys.ecdh.computeSecret(serverPublic);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), clientPublic, serverPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, keys.auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
  const sealed = body.subarray(21 + idLength);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(sealed.subarray(-16));
  const padded = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  // The data, then the delimiter 2 of the last record, then zeros.
  const end = padded.lastIndexOf(2);
  return padded.subarray(0, end).toString();
}

/** Checks a VAPID token (ES256) against the public key it names, and returns its claims. */
function checkToken(token: string, key: string) {
  const [header, claims, signature] = token.split(".");
  const point = Buffer.from(key, "base64url");
  const publicKey = createPublicKey({
    key: { kty: "EC", crv: "P-256", x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) },
    format: "jwk",
  });
  const signed = Buffer.from(`${header}.${claims}`);
  if (!verify("sha256", signed, { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))) {
    throw new Error("the VAPID token's signature is wrong");
  }
  return JSON.parse(Buffer.from(claims!, "base64url").toString()) as Received["claims"];
}

/**
 * Starts a push service. `subscription` makes a subscription of a device at it, with keys the service keeps, as a
 * browser does; `answer` sets the statuses the next pushes to an endpoint get, 201 after them; `received` holds what
 * it took, oldest first, and `refused` why it refused a push it could not read.
 */
export function startPushService() {
  const { cert, key } = makeCertificate();
  const devices = new Map<string, { ecdh: ReturnType<typeof createECDH>; auth: Buffer }>();
  const answers = new Map<string, number[]>();
  const received: Received[] = [];
  const refused: string[] = [];
  const arrived = new Set<() => void>();
  let made = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert, key },
    async fetch(request) {
      const endpoint = request.url;
      const body = Buffer.from(await request.arrayBuffer());
      const device = devices.get(endpoint);
      if (request.method !== "POST" || !device) return new Response("no such subscription", { status: 404 });
      const status = answers.get(endpoint)?.shift() ?? 201;
      try {
        const [, token, publicKey] = /^vapid t=([^,]+), k=(\S+)$/.exec(request.headers.get("authorization") ?? "")!;
        if (request.headers.get("content-encoding") !== "aes128gcm") throw new Error("not aes128gcm");
        const text = decrypt(body, device);
        received.push({
          endpoint,
          token: token!,
          key: publicKey!,
          claims: checkToken(token!, publicKey!),
          ttl: request.headers.get("ttl") ?? "",
          urgency: request.headers.get("urgency"),
          topic: request.headers.get("topic"),
          text,
          payload: JSON.parse(text),
        });
      } catch (error) {
        refused.push(String(error));
        return new Response("bad push", { status: 400 });
      }
      for (const listener of arrived) listener();
      return status === 201
        ? new Response(null, { status })
        : Response.json({ reason: status === 410 ? "Unregistered" : "Other" }, { status });
    },
  });
  const origin = `https://127.0.0.1:${server.port}`;
  return {
    origin,
    received,
    refused,
    /** A new subscription at this service, as `PushSubscription.toJSON()` gives it. */
    subscription() {
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      const auth = randomBytes(16);
      const endpoint = `${origin}/push/${++made}`;
      devices.set(endpoint, { ecdh, auth });
      return { endpoint, p256dh: b64(ecdh.getPublicKey()), auth: b64(auth), ecdh };
    },
    answer: (endpoint: string, ...statuses: number[]) => void answers.set(endpoint, statuses),
    /** Waits until the service has taken `count` pushes in all. */
    until(count: number) {
      return new Promise<Received[]>((resolve) => {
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
