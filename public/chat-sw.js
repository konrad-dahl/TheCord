// The chat origin's build pin (docs/decisions/chat-origin.md, docs/build-verification.md). Plain JavaScript with no imports,
// because it is served as it is and its own hash is in the published manifest.
//
// The first time it sees a build manifest whose signature verifies against the published key (Ed25519), it pins the
// manifest and the key. From then on a script, style or wasm file under /_next/static or /chat-app/ is answered only when its sha384 is
// in the pinned manifest. On a navigation it fetches the published manifest again: a different one that verifies against
// the pinned key and has a higher sequence is a new build, and the worker answers the navigation with its own page that asks
// the person to update (a form, no script); one that does not verify is refused. What the server answers a navigation must be a
// redirect or hash to the pinned chat-shell.html, whatever type it calls itself; a file on a message is the one exception, and
// it is only ever saved. Only a press of that button, or the same message from the chat page's prompt, moves the pin. Nothing
// here runs on a timer: every check is a navigation, a request for a file, or a message.
//
// With a pin in place the worker fails closed: a request that fails, a body that is cut short or an error of its own is answered
// with the worker's page or a 503, never with a second, unchecked trip to the network.
//
// A deploy publishes the new manifest, log entry and signature just before it swaps the server, and the worker reads them and the
// files in several requests, so what it reads can straddle that. It therefore refuses only what still reads the same when it
// reads again, takes a published file it could not read for no verdict, and offers a newer build only once the server answers
// with it. With a pin in place none of that loads anything that is not checked against it.
//
// The pin cannot be kept from the server: on a Clear-Site-Data header the browser empties the caches and removes this worker
// before the worker is handed the response, and it does so for answers the worker never sees too (docs/security/web-client-limit.md).
// What the worker can do, while it still runs, is refuse: an answer it fetched that carries the header, and everything once a
// pin it has read is gone. It does not take what is published then for a first sight.
//
// A signature alone does not say that everyone is served the same build: a server could show one person a build the owner
// signed for no one else. So a build is also required to be in Sigstore's public Rekor log, and the worker checks the proof
// itself before it pins a build or moves the pin: the log entry holds this manifest, signed by this key, its leaf is
// in the Merkle tree by the proof that is published with it, and the tree's root is signed by Rekor's own key (below). A
// build that is signed and has no such proof is refused, and so is one whose proof does not check.
"use strict";

const PIN_CACHE = "thecord-build-pin";
const FILE_CACHE = "thecord-build-files";
const MANIFEST_PATH = "/.well-known/thecord/build-manifest.json";
const SIGNATURE_PATH = "/.well-known/thecord/build-manifest.sig";
const KEY_PATH = "/.well-known/thecord/build-key";
const LOG_PATH = "/.well-known/thecord/build-log.json";
const ACCEPT_PATH = "/.well-known/thecord/accept-update";
const WORKER_FILE = "chat-sw.js";
// The one HTML page of the chat client, a build file like any other: a page the chat origin answers must hash to this entry
const SHELL_FILE = "chat-shell.html";
// The session's own hand-over, whose ticket works once: the worker never fetches these a second time
const HANDOVER_PATHS = ["/chat-start", "/chat-enter", "/chat-session"];
// Where the files on messages are (src/lib/attachments.ts). A browser shows the worker a download link as a navigation.
const ATTACHMENT_PATH = "/api/attachments/";
const MESSAGE = "thecord-build";
const STATUS = "thecord-build-status";
const ACCEPT = "thecord-build-accept";

// What a pinned or candidate record is stored as: one cache entry per part, under a path of its own
const PARTS = ["manifest", "signature", "key"];
// The log entry is a part too, but a pin made before the log was required has none and is still a pin
const OPTIONAL_PARTS = ["log"];
const pinUrl = (slot, part) => `/__thecord/${slot}/${part}`;

function bytesFromBase64(text) {
  const raw = atob(String(text).trim());
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function base64FromBytes(bytes) {
  let raw = "";
  for (const byte of new Uint8Array(bytes)) raw += String.fromCharCode(byte);
  return btoa(raw);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** A same-origin path to return to after the update, or "/" for anything else. */
function safeNext(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

function parseManifest(text) {
  try {
    const manifest = JSON.parse(text);
    if (manifest && manifest.version === 1 && Number.isFinite(manifest.sequence) && manifest.files && typeof manifest.files === "object") return manifest;
  } catch {
    // not JSON: not a manifest
  }
  return null;
}

// Rekor's public key (https://rekor.sigstore.dev/api/v1/log/publicKey), the base64 of its SPKI: ECDSA P-256. It signs the
// checkpoint of every shard of the log. It is part of this file, so it is covered by the manifest's hash like the rest.
const REKOR_PUBLIC_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2G2Y+2tabdTV5BcGiBIx0a9fAFwrkBbmLSGtks4L3qX6yYY0zufBnhC8Ur/iy55GhWP/9A/bY2LhC30M9+RYtw==";
const REKOR_ORIGIN = "rekor.sigstore.dev";

function hex(bytes) {
  let out = "";
  for (const byte of new Uint8Array(bytes)) out += byte.toString(16).padStart(2, "0");
  return out;
}

function bytesFromHex(text) {
  if (typeof text !== "string" || !/^([0-9a-f]{2})+$/i.test(text)) throw new Error("not hex");
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** An ECDSA signature in DER (what Rekor writes) as the r || s of 64 bytes that Web Crypto takes. Throws on anything else. */
function rawEcdsa(der) {
  let at = 0;
  const read = () => {
    if (at >= der.length) throw new Error("short");
    return der[at++];
  };
  if (read() !== 0x30) throw new Error("not a sequence");
  let length = read();
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count < 1 || count > 2) throw new Error("length");
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + read();
  }
  if (at + length !== der.length) throw new Error("length");
  const out = new Uint8Array(64);
  for (let half = 0; half < 2; half++) {
    if (read() !== 0x02) throw new Error("not an integer");
    const size = read();
    if (size === 0 || size & 0x80 || at + size > der.length) throw new Error("integer");
    let value = der.slice(at, at + size);
    at += size;
    while (value.length > 32 && value[0] === 0) value = value.slice(1);
    if (value.length > 32) throw new Error("integer too large");
    out.set(value, half * 32 + 32 - value.length);
  }
  if (at !== der.length) throw new Error("trailing bytes");
  return out;
}

/**
 * The inclusion of a leaf in a Merkle tree (RFC 6962 / RFC 9162): the hash chain of `proof` from the leaf must end in `root`.
 * Hashes are Uint8Arrays of 32 bytes; `sha256` is async.
 */
async function merkleInclusion(sha256, index, size, leaf, proof, root) {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(size) || index < 0 || index >= size) return false;
  const diff = BigInt(index) ^ BigInt(size - 1);
  const inner = diff === 0n ? 0 : diff.toString(2).length;
  const border = (BigInt(index) >> BigInt(inner)).toString(2).replace(/0/g, "").length;
  if (proof.length !== inner + border) return false;
  const node = (left, right) => sha256(concat(new Uint8Array([1]), left, right));
  let result = leaf;
  for (let i = 0; i < inner; i++) result = ((BigInt(index) >> BigInt(i)) & 1n) === 0n ? await node(result, proof[i]) : await node(proof[i], result);
  for (let i = inner; i < proof.length; i++) result = await node(proof[i], result);
  return sameBytes(result, root);
}

/**
 * Whether a Rekor log entry (the object Rekor returns for an entry, with its `verification.inclusionProof`) is in the log:
 * the leaf hash of its body is in the tree by the proof, and the tree's root, with its size, is in a checkpoint signed by
 * Rekor's key. Says nothing of what the entry is about (see rekorEntryIsFor). Answers { ok: true, logIndex } or { ok: false, reason }.
 */
async function verifyRekorInclusion(entry, crypto, rekorKey = REKOR_PUBLIC_KEY) {
  const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  try {
    const proof = entry && entry.verification && entry.verification.inclusionProof;
    if (!proof || typeof entry.body !== "string") return { ok: false, reason: "the entry has no inclusion proof" };
    const index = proof.logIndex;
    const size = proof.treeSize;
    // The proof's index is the entry's place in its own shard's tree (the entry's logIndex counts the shards before it); the leaf hash ties the two
    const root = bytesFromHex(proof.rootHash);
    const hashes = proof.hashes.map(bytesFromHex);
    if (root.length !== 32 || hashes.some((hash) => hash.length !== 32)) return { ok: false, reason: "a hash is not 32 bytes" };
    const leaf = await sha256(concat(new Uint8Array([0]), bytesFromBase64(entry.body)));
    if (!(await merkleInclusion(sha256, index, size, leaf, hashes, root))) return { ok: false, reason: "the proof does not reach the root" };

    // The checkpoint: a signed note. Its body is "origin\nsize\nbase64 root\n", then a blank line and one line per signature.
    const note = String(proof.checkpoint);
    const split = note.indexOf("\n\n");
    if (split < 0) return { ok: false, reason: "the checkpoint is not a signed note" };
    const text = note.slice(0, split + 1);
    const [origin, sizeLine, rootLine, ...extra] = text.split("\n");
    if (!origin.startsWith(REKOR_ORIGIN + " - ") || String(size) !== sizeLine || extra.length !== 1 || extra[0] !== "" || !sameBytes(bytesFromBase64(rootLine), root)) {
      return { ok: false, reason: "the checkpoint is not Rekor's, or is for another tree" };
    }
    const spki = bytesFromBase64(rekorKey);
    const keyId = new Uint8Array(await crypto.subtle.digest("SHA-256", spki));
    const key = await crypto.subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    for (const line of note.slice(split + 2).split("\n")) {
      const match = /^— (\S+) (\S+)$/.exec(line);
      if (!match || match[1] !== REKOR_ORIGIN) continue;
      const signed = bytesFromBase64(match[2]);
      if (signed.length < 5 || !sameBytes(signed.slice(0, 4), keyId.slice(0, 4))) continue;
      let raw;
      try {
        raw = rawEcdsa(signed.slice(4));
      } catch {
        continue;
      }
      if (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, raw, new TextEncoder().encode(text))) return { ok: true, logIndex: index };
    }
    return { ok: false, reason: "the checkpoint carries no signature of Rekor's key" };
  } catch {
    return { ok: false, reason: "the entry is malformed" };
  }
}

/** What the manifest is wrapped as when it is logged: the DSSE type its envelope names (scripts/lib/rekor.mjs makes the same). */
const DSSE_PAYLOAD_TYPE = "application/vnd.thecord.build-manifest.v1+json";

/** The bytes a DSSE signature covers (the pre-authentication encoding): "DSSEv1", then the type and the payload, each with its length. */
function dssePae(payload) {
  const encoder = new TextEncoder();
  const type = encoder.encode(DSSE_PAYLOAD_TYPE);
  return concat(encoder.encode(`DSSEv1 ${type.length} ${DSSE_PAYLOAD_TYPE} ${payload.length} `), payload);
}

/**
 * Whether a Rekor entry's body says what this build says: a `dsse` entry whose payload is this manifest (the sha256 of its bytes)
 * and which carries a signature over it by the build's own key (the base64 of its SPKI), checked here and not taken from Rekor's word.
 */
async function rekorEntryIsFor(entry, { manifest, key }, crypto) {
  try {
    const body = JSON.parse(new TextDecoder().decode(bytesFromBase64(entry.body)));
    if (!body || body.kind !== "dsse" || body.apiVersion !== "0.0.1" || !body.spec) return false;
    const payload = new TextEncoder().encode(manifest);
    const hash = body.spec.payloadHash;
    if (!hash || hash.algorithm !== "sha256" || String(hash.value).toLowerCase() !== hex(await crypto.subtle.digest("SHA-256", payload))) return false;
    const spki = bytesFromBase64(key);
    const publicKey = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    for (const signed of body.spec.signatures || []) {
      const pem = new TextDecoder().decode(bytesFromBase64(signed.verifier));
      if (!sameBytes(bytesFromBase64(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")), spki)) continue;
      if (await crypto.subtle.verify({ name: "Ed25519" }, publicKey, bytesFromBase64(signed.signature), dssePae(payload))) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** "valid" when the build's log entry names this manifest, signature and key and is in Rekor's log; "invalid" otherwise (also when there is none). */
async function verifyBuildLog(log, build, crypto, rekorKey = REKOR_PUBLIC_KEY) {
  if (!log) return "invalid";
  let entry;
  try {
    entry = JSON.parse(log);
  } catch {
    return "invalid";
  }
  if (!entry || typeof entry !== "object") return "invalid";
  if (!(await rekorEntryIsFor(entry, build, crypto))) return "invalid";
  return (await verifyRekorInclusion(entry, crypto, rekorKey)).ok ? "valid" : "invalid";
}

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
};

function page(title, body, status) {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(title)}</title><style>a{display:inline-block;padding:.75rem 0;color:#e69f0c}body{font:16px/1.5 system-ui,sans-serif;background:#1b1a19;color:#ede7dc;margin:0;padding:2rem}` +
    `main{max-width:36rem;margin:0 auto}button{font:inherit;padding:.75rem 1.25rem;min-height:44px;border:0;border-radius:6px;background:#e69f0c;color:#201c16;cursor:pointer}` +
    `code{background:#2e2c29;padding:.1rem .3rem;border-radius:4px}</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

/**
 * The worker's logic, with its environment passed in so a test can run it: caches, fetch, crypto, the page's origin and
 * the clients. `createBuildGuard` is what the events below call.
 */
function createBuildGuard(env) {
  const { caches, crypto, origin } = env;
  // Rekor's key; a test of the worker passes its own log's key
  const rekorKey = env.rekorKey || REKOR_PUBLIC_KEY;
  let current = "unverified";
  let checking = null;
  // Whether this run of the worker has read a pin. TheCord never deletes one, so one that was read and is gone was cleared
  let held = false;
  // Set for the rest of this run once an answer asked the browser to clear the site's data while there was a pin
  let cleared = false;

  async function cacheOf(name) {
    return caches.open(name);
  }

  /** Every request the worker makes: the answer is looked at for the header whatever it was asked for. */
  async function network(request) {
    const response = await env.fetch(request);
    if (held && response.headers.has("clear-site-data")) cleared = true;
    return response;
  }

  /** Whether the server has asked for the pin to be cleared, or a pin this run has read is no longer there. */
  async function emptied() {
    if (cleared) return true;
    if (!held) return false;
    return !(await (await cacheOf(PIN_CACHE)).match(pinUrl("pin", "manifest")));
  }

  async function readSlot(slot) {
    const cache = await cacheOf(PIN_CACHE);
    const out = {};
    for (const part of PARTS) {
      const hit = await cache.match(pinUrl(slot, part));
      if (!hit) return null;
      out[part] = await hit.text();
    }
    for (const part of OPTIONAL_PARTS) {
      const hit = await cache.match(pinUrl(slot, part));
      out[part] = hit ? await hit.text() : "";
    }
    const manifest = parseManifest(out.manifest);
    if (manifest && slot === "pin") held = true;
    return manifest ? { ...out, parsed: manifest } : null;
  }

  async function writeSlot(slot, record) {
    const cache = await cacheOf(PIN_CACHE);
    for (const part of [...PARTS, ...OPTIONAL_PARTS]) await cache.put(pinUrl(slot, part), new Response(record[part] ?? "", { headers: { "Content-Type": "text/plain" } }));
    if (slot === "pin") held = true;
  }

  async function clearSlot(slot) {
    const cache = await cacheOf(PIN_CACHE);
    for (const part of [...PARTS, ...OPTIONAL_PARTS]) await cache.delete(pinUrl(slot, part));
  }

  /** A published file: its text, null when the server says there is none, undefined when it could not be read. */
  async function fetchText(path) {
    try {
      const response = await network(new Request(new URL(path, origin), { cache: "no-store", credentials: "omit" }));
      if (response.ok) return await response.text();
      return response.status >= 500 ? undefined : null;
    } catch {
      return undefined;
    }
  }

  /**
   * The manifest, its signature, the key and the log entry the server publishes, or null when there is no manifest to read
   * (offline). `unread` when one of the others could not be read, which is not the same as the server saying it has none.
   */
  async function fetchPublished() {
    const manifest = await fetchText(MANIFEST_PATH);
    if (typeof manifest !== "string") return null;
    const signature = await fetchText(SIGNATURE_PATH);
    const key = await fetchText(KEY_PATH);
    const log = await fetchText(LOG_PATH);
    return { manifest, signature, key, log, unread: [signature, key, log].includes(undefined), parsed: parseManifest(manifest) };
  }

  /**
   * The published files are several requests, and a deploy can change them or the server in between: the manifest of one build
   * with the signature of the next, or the manifest of the old build and the worker file of the new. So a refusal stands only
   * when the published files read the same afterwards; when they have changed, what is published now is judged instead.
   */
  async function settled(published, judge) {
    for (let look = 0; ; look++) {
      const verdict = await judge(published);
      if (verdict.state !== "refused" || look === 2 || (await emptied())) return verdict;
      const again = await fetchPublished();
      if (!again || ["manifest", "signature", "key", "log"].every((part) => again[part] === published[part])) return verdict;
      published = again;
    }
  }

  /** "valid" when the published log entry is for this build (signed by `key`) and Rekor's log holds it. */
  function logged(published, key) {
    return verifyBuildLog(published.log, { manifest: published.manifest, key }, crypto, rekorKey);
  }

  /** "valid", "invalid" (a bad or missing signature, key or manifest) or "unsupported" (this browser has no Ed25519). */
  async function verify(manifest, signature, key) {
    if (!signature || !key) return "invalid";
    let publicKey;
    let bytes;
    let sig;
    try {
      bytes = bytesFromBase64(key);
      sig = bytesFromBase64(signature);
    } catch {
      return "invalid";
    }
    try {
      publicKey = await crypto.subtle.importKey("spki", bytes, { name: "Ed25519" }, false, ["verify"]);
    } catch (error) {
      return error && error.name === "NotSupportedError" ? "unsupported" : "invalid";
    }
    try {
      return (await crypto.subtle.verify({ name: "Ed25519" }, publicKey, sig, new TextEncoder().encode(manifest))) ? "valid" : "invalid";
    } catch {
      return "invalid";
    }
  }

  async function sha384(buffer) {
    return "sha384-" + base64FromBytes(await crypto.subtle.digest("SHA-384", buffer));
  }

  /**
   * Pins the published manifest when nothing is pinned yet, its signature verifies and Rekor's log holds it. Answers the state:
   * "unverified" when there is no signature that verifies (nothing is pinned, as before), "refused" when it is signed and not
   * in the public log (nothing is pinned and nothing of it is loaded).
   */
  async function pinFirst() {
    const published = await fetchPublished();
    if (!published) return "unverified";
    const { state, build } = await settled(published, async (set) => {
      // No verdict leaves a refusal standing
      if (set.unread) return { state: current === "refused" ? "refused" : "unverified" };
      if (!set.parsed || (await verify(set.manifest, set.signature, set.key)) !== "valid") return { state: "unverified" };
      if ((await logged(set, set.key)) !== "valid") return { state: "refused" };
      return { state: "pinned", build: set };
    });
    if (build) await writeSlot("pin", { manifest: build.manifest, signature: build.signature, key: build.key, log: build.log });
    return state;
  }

  /**
   * What the pin is, for the page to tell the groups it is in (src/lib/e2ee/builds.ts): the manifest's sequence, the sha384 of the
   * manifest's bytes and the sha384 of the key text that signed it. All null when nothing is pinned. The commit the manifest names
   * and the key text itself ride along for the page to show the person (BuildInfo); no group compares them.
   */
  async function pinInfo() {
    const pin = await readSlot("pin");
    if (!pin) return { sequence: null, hash: null, key: null, commit: null, publicKey: null };
    const encoder = new TextEncoder();
    return {
      sequence: pin.parsed.sequence,
      hash: await sha384(encoder.encode(pin.manifest)),
      key: await sha384(encoder.encode(pin.key.trim())),
      commit: typeof pin.parsed.commit === "string" ? pin.parsed.commit : null,
      publicKey: pin.key.trim(),
    };
  }

  async function tell(state) {
    current = state;
    if (!env.clients) return;
    const info = await pinInfo();
    for (const client of await env.clients.matchAll({ type: "window" })) client.postMessage({ type: MESSAGE, state, ...info });
  }

  /** The sha384 of what the server answers for a build file now: undefined when it does not answer with it, null when the body is cut short. */
  async function servedHash(name) {
    const response = await network(new Request(new URL("/" + name, origin), { cache: "no-store", credentials: "omit" })).catch(() => null);
    if (!response || !response.ok) return undefined;
    const body = await response.arrayBuffer().catch(() => null);
    return body === null ? null : sha384(body);
  }

  /** What one reading of the published files means for the pin: { state, candidate }, with state null when it is no verdict. */
  async function judge(pin, published) {
    if (published.unread) return { state: null };
    let state = "pinned";
    let candidate = null;
    if (published.manifest !== pin.manifest || published.signature !== pin.signature) {
      const verdict = published.parsed && published.key === pin.key ? await verify(published.manifest, published.signature, pin.key) : "invalid";
      // A signed build is a new build only when it is also in the public log
      if (verdict === "valid" && published.parsed.sequence > pin.parsed.sequence && (await logged(published, pin.key)) === "valid") {
        candidate = { manifest: published.manifest, signature: published.signature, key: pin.key, log: published.log };
        state = "update";
      } else {
        return { state: "refused", candidate: null };
      }
    }
    const next = candidate ? parseManifest(candidate.manifest) : null;
    const worker = await servedHash(WORKER_FILE);
    if (next) {
      // A newer build is published and the server still answers with the pinned one, by the worker file or by the shell: a
      // deploy publishes before it swaps. There is nothing to offer yet and nothing to refuse; the pin holds as it is.
      const stillPinned = (name, hash) => Boolean(hash) && hash === pin.parsed.files[name] && hash !== next.files[name];
      if (stillPinned(WORKER_FILE, worker) || stillPinned(SHELL_FILE, await servedHash(SHELL_FILE))) return { state: "pinned", candidate: null };
    }
    // The worker file the server hands out must be the pinned one, or the one the candidate names; a body that was cut short is neither
    const expected = (next ?? pin.parsed).files[WORKER_FILE];
    if (expected && worker !== undefined && worker !== expected) return { state: "refused", candidate: null };
    return { state, candidate };
  }

  /** Compares what the server publishes now with the pin. One check at a time; the answer is the state, and it is told to the pages. */
  async function evaluate() {
    if (!checking) {
      checking = (async () => {
        try {
          const pin = await readSlot("pin");
          if (!pin) {
            // A pin that was cleared is not a first visit: what the server publishes now is not pinned in its place
            const state = (await emptied()) ? "refused" : await pinFirst();
            await tell(state);
            return state;
          }
          const published = await fetchPublished();
          if (await emptied()) {
            await tell("refused");
            return "refused";
          }
          const verdict = published ? await settled(published, (set) => judge(pin, set)) : { state: null };
          const state = (await emptied()) ? "refused" : verdict.state;
          // Offline, or a published file could not be read: nothing to compare, and the pin still holds every file
          if (!state) return current === "update" || current === "refused" ? current : "pinned";
          if (state === "update") await writeSlot("candidate", verdict.candidate);
          else await clearSlot("candidate");
          await tell(state);
          return state;
        } finally {
          checking = null;
        }
      })();
    }
    return checking;
  }

  /** Moves the pin to the candidate, which verified against the pinned key when it was stored and is checked again now. */
  async function accept() {
    const pin = await readSlot("pin");
    const candidate = await readSlot("candidate");
    if (!pin || !candidate) return false;
    if (candidate.key !== pin.key || (await verify(candidate.manifest, candidate.signature, pin.key)) !== "valid") return false;
    if ((await logged(candidate, pin.key)) !== "valid") return false;
    if (candidate.parsed.sequence <= pin.parsed.sequence) return false;
    await writeSlot("pin", candidate);
    await clearSlot("candidate");
    await (await cacheOf(FILE_CACHE)).keys().then(async (keys) => {
      const cache = await cacheOf(FILE_CACHE);
      for (const key of keys) await cache.delete(key);
    });
    await tell("pinned");
    return true;
  }

  function blocked(reason) {
    return new Response(`Blocked by the pinned build: ${reason}`, { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }

  /** A script, style or wasm file of the build. Nothing is answered once the pin was cleared or asked to be, a verified copy included. */
  async function guardedFile(request, path) {
    const answer = await pinnedFile(request, path);
    if (!(await emptied())) return answer;
    // The open page is told, so it says to enter nothing; the file is refused whether or not that reaches it
    if (current !== "refused") await tell("refused").catch(() => undefined);
    return blocked("the pinned build was cleared from this browser");
  }

  /** The file, only if its hash is in the pinned manifest; null when nothing is pinned. */
  async function pinnedFile(request, path) {
    const pin = await readSlot("pin");
    // Nothing is pinned. An unsigned build runs as it would without the worker, but a signed build that is not in the public log is loaded in no part
    if (!pin) return current === "refused" ? blocked("the build is not in the public log") : null;
    const expected = pin.parsed.files[path.slice(1)];
    if (!expected) {
      void evaluate();
      return blocked("not in the pinned manifest");
    }
    const files = await cacheOf(FILE_CACHE);
    const stored = await files.match(`/__verified/${encodeURIComponent(path)}/${encodeURIComponent(expected)}`);
    if (stored) return stored;
    const response = await network(request);
    // An error answer has bytes of the server's choosing too, and they are not the file
    if (!response.ok) return blocked("the server did not give the file");
    const body = await response.arrayBuffer().catch(() => null);
    if (body === null || (await sha384(body)) !== expected) {
      void evaluate();
      return blocked("the file differs from the pinned manifest");
    }
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.set("content-length", String(body.byteLength));
    // Keeping the copy may fail (a full disk); the bytes are verified all the same
    await files.put(`/__verified/${encodeURIComponent(path)}/${encodeURIComponent(expected)}`, new Response(body.slice(0), { status: 200, headers })).catch(() => undefined);
    return new Response(body, { status: 200, headers });
  }

  function updatePage(candidate, url) {
    const commit = String(candidate?.parsed.commit ?? "").replace(/[^0-9a-f]/gi, "").slice(0, 12);
    const next = escapeHtml(safeNext(url.pathname + url.search));
    return page(
      "TheCord update / uppdatering",
      `<h1>A new version of TheCord is ready</h1>` +
        `<p>The chat has changed since you last opened it. The change is signed by TheCord's owner key and recorded in the public log${commit ? ` (build <code>${escapeHtml(commit)}</code>)` : ""}, and none of it has been loaded.</p>` +
        `<h1>En ny version av TheCord är redo</h1><p>Chatten har ändrats sedan du senast öppnade den. Ändringen är signerad med TheCords ägarnyckel och finns i den öppna loggen, och inget av den har laddats.</p>` +
        `<form method="post" action="${ACCEPT_PATH}"><input type="hidden" name="next" value="${next}"><button type="submit">Update / Uppdatera</button></form>`,
      200,
    );
  }

  function refusedPage() {
    return page(
      "TheCord refused / nekades",
      `<h1>This version of TheCord was refused</h1><p>The files the server sent are not the ones you installed, or the change is not signed by TheCord's owner key, or it is not in the public log of builds. Nothing of it was loaded. Do not enter anything here.</p>` +
        `<h1>Den här versionen av TheCord nekades</h1><p>Filerna servern skickade är inte de du installerade, eller ändringen är inte signerad med TheCords ägarnyckel, eller finns den inte i den öppna loggen över versioner. Inget av dem laddades. Skriv inte in något här.</p>`,
      503,
    );
  }

  /** The page for a pin that was cleared, or that the server asked the browser to clear. */
  function clearedPage() {
    return page(
      "TheCord refused / nekades",
      `<h1>What TheCord saved in this browser was cleared</h1><p>The server told your browser to delete the site's stored data, or the version you installed is no longer there. TheCord never asks for this, and nothing of the answer was loaded. Unless you cleared it yourself, do not enter anything here or at your next visit: your browser may take that visit for your first one and check nothing.</p>` +
        `<h1>Det TheCord hade sparat i webbläsaren har raderats</h1><p>Servern sa åt webbläsaren att radera webbplatsens sparade data, eller så finns versionen du installerade inte kvar. TheCord ber aldrig om det, och inget av svaret laddades. Har du inte raderat det själv, skriv inte in något här eller vid nästa besök: webbläsaren kan ta det besöket för ditt första och inte kontrollera något.</p>`,
      503,
    );
  }

  /** A type the browser draws as a document that can run scripts. */
  const isDocument = (response) => /^\s*(text\/html|application\/xhtml\+xml|image\/svg\+xml|(text|application)\/xml)\b/i.test(response.headers.get("content-type") ?? "");

  // A navigation does not follow redirects itself, so the browser shows the worker one as "opaqueredirect", with no status
  const isRedirect = (response) => response.type === "opaqueredirect" || ([301, 302, 303, 307, 308].includes(response.status) && response.headers.has("location"));

  /** The reason a server gives when it has stopped serving the chat client itself (status 503, `X-Chat-Stopped`, letters and underscores only), or null. */
  const stoppedReason = (response) => {
    const reason = response.headers.get("x-chat-stopped") ?? "";
    return response.status === 503 && /^[a-z_]{1,40}$/.test(reason) ? reason : null;
  };

  /** The worker's own words for a stopped chat: none of the server's page is shown, so the server cannot put its own text in the worker's place. */
  function stoppedPage(reason) {
    return page(
      "TheCord paused / pausad",
      `<h1>The chat is paused</h1><p>The server found that the files the chat runs from do not match the version its owner signed, and has stopped handing out the chat. What was already sent is kept. Text you have not sent yet stays in a tab you already have open. It comes back by itself when the files match again: try again in a minute.</p><p>Reason: <code>${escapeHtml(reason)}</code></p>` +
        `<h1>Chatten är pausad</h1><p>Servern upptäckte att filerna chatten körs från inte stämmer med den version som ägaren har signerat, och har slutat dela ut chatten. Det som redan är skickat finns kvar. Text du inte hunnit skicka ligger kvar i en flik du redan har öppen. Chatten kommer tillbaka av sig själv när filerna stämmer igen: försök igen om en minut.</p><p>Orsak: <code>${escapeHtml(reason)}</code></p>`,
      503,
    );
  }

  /** A file on a message, to be saved and not drawn: the headers are the worker's own, so nothing the server sent can run. */
  function savedFile(response) {
    const disposition = (response.headers.get("content-disposition") ?? "").replace(/^inline\b/i, "attachment");
    return new Response(response.body, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": /^attachment\b/i.test(disposition) ? disposition : "attachment",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "no-store",
      },
    });
  }

  /** The answer to a navigation that brought nothing the worker could let through, and nothing that looks like a changed chat. */
  function notLoadedPage(url) {
    // The hand-over's addresses work once, and a file or data asked for on its own would end here again: trying again starts from the chat
    const fromChat = HANDOVER_PATHS.includes(url.pathname) || url.pathname.startsWith("/api/");
    const retry = escapeHtml(fromChat ? "/servers" : safeNext(url.pathname + url.search));
    return page(
      "TheCord not loaded / inte laddad",
      `<h1>TheCord could not be loaded</h1><p>The server could not be reached, or what it sent was cut off or was not the chat. None of it was loaded. Check that you are online and try again.</p>` +
        `<h1>TheCord kunde inte laddas</h1><p>Servern gick inte att nå, eller så blev det den skickade avbrutet eller var inte chatten. Inget av det laddades. Kontrollera att du är uppkopplad och försök igen.</p>` +
        `<p><a href="${retry}">Try again / Försök igen</a></p>`,
      503,
    );
  }

  /** The same navigation again, past the browser's HTTP cache. */
  function fetchFresh(request) {
    return network(new Request(request, { cache: "no-store" }));
  }

  /**
   * Fetches a navigation and answers it only when it is a redirect or the pinned shell, whatever type the server gives it. The
   * bytes that are hashed are the bytes that are answered: the page is never fetched a second time for the browser. A body that
   * was already consumed or cut short, or that does not hash as pinned and may be a copy from the HTTP cache, is fetched again
   * with cache "no-store" before anything is decided, except when the request can be made only `once`. { mismatch: response }
   * when it is neither; throws when the server cannot be reached.
   */
  async function guardedPage(request, expected, once) {
    let response = await network(request);
    let fresh = once || request.cache === "no-store";
    for (;;) {
      if (isRedirect(response)) return { response };
      if (stoppedReason(response)) return { stopped: stoppedReason(response) };
      const body = response.bodyUsed ? null : await response.arrayBuffer().catch(() => null);
      if (expected && body !== null && (await sha384(body)) === expected) {
        const headers = new Headers(response.headers);
        headers.delete("content-encoding");
        headers.set("content-length", String(body.byteLength));
        return { response: new Response(body, { status: response.status, statusText: response.statusText, headers }) };
      }
      if (fresh) return { mismatch: response };
      response = await fetchFresh(request);
      fresh = true;
    }
  }

  /**
   * What a navigation is answered with. Whether the pin was cleared is asked last, after every request the answer took: a
   * redirect shows the worker no headers, so a pin that is gone says it.
   */
  async function navigation(request, url) {
    const answer = await pinnedNavigation(request, url);
    return (await emptied()) ? clearedPage() : answer;
  }

  async function pinnedNavigation(request, url) {
    const state = await evaluate();
    if (state === "update") return updatePage(await readSlot("candidate"), url);
    if (state === "refused") return refusedPage();
    const pin = await readSlot("pin");
    if (!pin) return null;
    if (request.method === "GET" && url.pathname.startsWith(ATTACHMENT_PATH)) {
      const file = await network(request);
      if (isRedirect(file)) return file;
      return file.ok ? savedFile(file) : notLoadedPage(url);
    }
    // The hand-over's ticket works once, and a body that was sent cannot be sent again
    const once = request.method !== "GET" || HANDOVER_PATHS.includes(url.pathname);
    const answer = await guardedPage(request, pin.parsed.files[SHELL_FILE], once);
    if (answer.stopped) return stoppedPage(answer.stopped);
    if (answer.response) return answer.response;
    // Not the pinned shell, or the manifest names none: nothing the server sent is loaded. A newer signed build may be why, so
    // look again, with a check that started after this answer.
    if (checking) await checking.catch(() => undefined);
    if ((await evaluate()) === "update") return updatePage(await readSlot("candidate"), url);
    // A document that is not the shell is a changed chat. A picture, a file or data opened at an address of its own is not, and
    // neither is the error page of a gateway that had no server behind it.
    const gateway = answer.mismatch.status === 502 || answer.mismatch.status === 504;
    return isDocument(answer.mismatch) && !gateway ? refusedPage() : notLoadedPage(url);
  }

  /** The files the pin covers: the Next build, the chat client's bundle (public/chat-app) and wasm. */
  const isBuildFile = (path) => path.startsWith("/_next/static/") || path.startsWith("/chat-app/") || path.endsWith(".wasm");

  /** Decided before respondWith is called, so it reads the request and nothing else. */
  function handles(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return false;
    }
    if (url.origin !== origin) return false;
    // Every navigation, whatever its address and method: the server can send the browser to any of them with a redirect
    if (request.mode === "navigate") return true;
    if (request.method === "POST") return url.pathname === ACCEPT_PATH;
    if (request.method !== "GET" || url.pathname.startsWith("/.well-known/thecord/")) return false;
    return isBuildFile(url.pathname);
  }

  async function respond(request, url) {
    if (request.method === "POST" && url.pathname === ACCEPT_PATH) {
      let next = "/";
      try {
        next = safeNext((await request.formData()).get("next"));
      } catch {
        // a body that is not a form: back to the start
      }
      await accept();
      return Response.redirect(new URL(next, origin).href, 303);
    }
    if (request.mode === "navigate") return navigation(request, url);
    if (request.method !== "GET" || url.pathname.startsWith("/.well-known/thecord/")) return null;
    if (isBuildFile(url.pathname)) return guardedFile(request, url.pathname);
    return null;
  }

  /** The worker's answer, or null for the browser to ask the network itself, which with a build pinned no failure leads to. */
  async function onFetch(request) {
    const url = new URL(request.url);
    if (url.origin !== origin) return null;
    try {
      return await respond(request, url);
    } catch {
      // A pin that cannot be read may well be there, so that counts as pinned
      const unpinned = current !== "refused" && !held && (await readSlot("pin").then((pin) => !pin, () => false));
      if (unpinned) return null;
      return request.mode === "navigate" ? notLoadedPage(url) : blocked("the file could not be checked");
    }
  }

  async function onMessage(data, reply) {
    if (!data) return;
    if (data.type === STATUS) {
      const state = await evaluate();
      reply({ type: MESSAGE, state, ...(await pinInfo()) });
    } else if (data.type === ACCEPT) {
      await accept();
    }
  }

  return { pinFirst, evaluate, accept, handles, onFetch, onMessage, state: () => current };
}

if (typeof self !== "undefined" && typeof self.registration !== "undefined") {
  const guard = createBuildGuard({ caches: self.caches, fetch: self.fetch.bind(self), crypto: self.crypto, origin: self.location.origin, clients: self.clients });
  // No skipWaiting: a new worker file waits for the page to be closed, so the one that pinned the build answers until then
  self.addEventListener("install", (event) => {
    event.waitUntil(guard.evaluate().catch(() => undefined));
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
  });
  self.addEventListener("fetch", (event) => {
    if (!guard.handles(event.request)) return;
    // No fallback for a rejection: it ends as a network error in the browser, which loads nothing
    event.respondWith(guard.onFetch(event.request).then((response) => response ?? fetch(event.request)));
  });
  self.addEventListener("message", (event) => {
    event.waitUntil(guard.onMessage(event.data, (reply) => event.source && event.source.postMessage(reply)).catch(() => undefined));
  });
}

if (typeof module !== "undefined") module.exports = { createBuildGuard, verifyRekorInclusion, rekorEntryIsFor, verifyBuildLog, dssePae, DSSE_PAYLOAD_TYPE, REKOR_PUBLIC_KEY, MANIFEST_PATH, SIGNATURE_PATH, KEY_PATH, LOG_PATH, ACCEPT_PATH };
