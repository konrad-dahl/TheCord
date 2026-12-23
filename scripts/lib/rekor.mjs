// Sigstore's public Rekor log: recording a signed build manifest in it, and checking the proof that it is there. Used by
// scripts/sign-manifest.mjs, scripts/log-manifest.mjs and scripts/verify-manifest.mjs, and by the tests.
// The proof is checked by the same code the browser's worker runs (public/chat-sw.js), so what CI publishes is what the worker accepts.
import { createPrivateKey, sign, webcrypto } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const worker = createRequire(import.meta.url)(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../public/chat-sw.js"));

export const LOG_FILE = "build-log.json";
export const ENVELOPE_FILE = "build-manifest.dsse.json";
export const REKOR_URL = "https://rekor.sigstore.dev";
export const REKOR_PUBLIC_KEY = worker.REKOR_PUBLIC_KEY;
export const DSSE_PAYLOAD_TYPE = worker.DSSE_PAYLOAD_TYPE;

/** The PEM of a public key given as the base64 of its SPKI. */
export function pemOf(publicKeyBase64) {
  return `-----BEGIN PUBLIC KEY-----\n${publicKeyBase64.trim().match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----\n`;
}

/**
 * The manifest as a DSSE envelope (https://github.com/secure-systems-lab/dsse), signed by the owner's key. Rekor's `dsse` type holds
 * an Ed25519 signature over a payload, and its entry can be found by the key, so every build the key ever signed is listed. (The
 * `hashedrekord` type cannot hold a pure Ed25519 signature, and `rekord` is not accepted for submission.) The envelope is a second
 * signature by the same key; the one in build-manifest.sig, over the bare bytes, is the one the worker checks first.
 */
export function dsseEnvelope(manifestText, privateKeyPem) {
  const payload = Buffer.from(manifestText, "utf8");
  const pae = Buffer.from(worker.dssePae(new Uint8Array(payload)));
  const signature = sign(null, pae, createPrivateKey(privateKeyPem)).toString("base64");
  return JSON.stringify({ payloadType: DSSE_PAYLOAD_TYPE, payload: payload.toString("base64"), signatures: [{ sig: signature }] });
}

/** What is put to Rekor for an envelope and the key that signed it. */
export function dsseEntry({ envelope, publicKeyBase64 }) {
  return {
    apiVersion: "0.0.1",
    kind: "dsse",
    spec: { proposedContent: { envelope, verifiers: [Buffer.from(pemOf(publicKeyBase64), "utf8").toString("base64")] } },
  };
}

/** Whether `logText` (the published build-log.json) is a Rekor entry for this build and is in the log. "valid" or "invalid". */
export function verifyBuildLog(logText, build, rekorKey = REKOR_PUBLIC_KEY) {
  return worker.verifyBuildLog(logText, build, webcrypto, rekorKey);
}

/** Why a log text does not verify, for a message: which of the two halves fails. */
export async function explainBuildLog(logText, build, rekorKey = REKOR_PUBLIC_KEY) {
  let entry;
  if (!logText) return "there is no log entry";
  try {
    entry = JSON.parse(logText);
  } catch {
    return "the log file is not JSON";
  }
  if (!(await worker.rekorEntryIsFor(entry, build, webcrypto))) return "the log entry does not hold this manifest signed by this key";
  const result = await worker.verifyRekorInclusion(entry, webcrypto, rekorKey);
  return result.ok ? "" : result.reason;
}

/**
 * Puts the envelope in the log (or finds it, when this exact entry is there already: Rekor answers 409 with its address) and returns
 * the entry as Rekor holds it, with its inclusion proof, as the text to publish. One request (tried again up to three times on a server error or a dropped connection), and one more to read an existing entry.
 */
export async function recordInRekor({ envelope, publicKeyBase64 }, { rekorUrl = REKOR_URL, fetchImpl = fetch, attempts = 3, pauseMs = 2000 } = {}) {
  const base = rekorUrl.replace(/\/+$/, "");
  const post = () =>
    fetchImpl(`${base}/api/v1/log/entries`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(dsseEntry({ envelope, publicKeyBase64 })),
    });
  // A server error or a dropped connection is tried again; an answer below 500 is final.
  let response;
  for (let attempt = 1; ; attempt++) {
    try {
      response = await post();
      if (response.status < 500 || attempt >= attempts) break;
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs * attempt));
  }
  let body;
  if (response.status === 201) body = await response.json();
  else if (response.status === 409) {
    const location = response.headers.get("location");
    if (!location) throw new Error("Rekor says the entry exists and gives no address for it");
    const existing = await fetchImpl(new URL(location, base + "/"), { headers: { Accept: "application/json" } });
    if (!existing.ok) throw new Error(`Rekor: reading the existing entry gave status ${existing.status}`);
    body = await existing.json();
  } else {
    throw new Error(`Rekor refused the entry: status ${response.status} ${(await response.text()).slice(0, 300)}`);
  }
  const [uuid, entry] = Object.entries(body)[0] ?? [];
  if (!uuid || !entry) throw new Error("Rekor's answer holds no entry");
  return JSON.stringify({ uuid, ...entry }, null, 2) + "\n";
}
