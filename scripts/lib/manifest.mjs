// The build manifest: what it holds, how it is written, signed and checked. Used by the scripts beside it and by the tests.
// The manifest is the exact bytes that are signed, so it is written in one canonical form (sorted keys, two spaces, a final newline).
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

export const MANIFEST_VERSION = 1;
export const MANIFEST_FILE = "build-manifest.json";
export const SIGNATURE_FILE = "build-manifest.sig";
export const KEY_FILE = "build-key";

/** The integrity string a browser's `integrity` attribute takes: sha384 and base64. */
export function integrityOf(bytes) {
  return "sha384-" + createHash("sha384").update(bytes).digest("base64");
}

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full));
    else out.push(full);
  }
  return out;
}

/** Every file of the build the browser can be sent: `.next/static` as `_next/static/...` and `public/` as its own paths. */
export function collectFiles({ distDir, publicDir }) {
  const files = {};
  const staticDir = path.join(distDir, "static");
  for (const file of filesUnder(staticDir)) files[`_next/static/${path.relative(staticDir, file).split(path.sep).join("/")}`] = integrityOf(readFileSync(file));
  if (publicDir) {
    for (const file of filesUnder(publicDir)) files[path.relative(publicDir, file).split(path.sep).join("/")] = integrityOf(readFileSync(file));
  }
  return files;
}

/** The manifest as the signed text: keys sorted, so two builds of the same files write the same bytes. */
export function canonicalManifest({ commit, sequence, files }) {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const manifest = { app: "thecord", algorithm: "sha384", commit, files: sorted, sequence, version: MANIFEST_VERSION };
  return JSON.stringify(manifest, null, 2) + "\n";
}

/** The hashes Next puts on its script tags (`integrity`), keyed by path under the build folder, which it reads at start. */
export function nextIntegrityManifest(files) {
  const out = {};
  for (const [name, hash] of Object.entries(files)) {
    if (name.startsWith("_next/static/") && /\.(js|css)$/.test(name)) out[name.slice("_next/".length)] = hash;
  }
  return JSON.stringify(out, null, 2);
}

export function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKeyBase64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

/** The public key in the form the worker takes, base64 of the SPKI: from a private PEM, a public PEM, or already that form. */
export function publicKeyBase64(input) {
  const text = String(input).trim();
  if (text.includes("BEGIN PRIVATE KEY")) return createPublicKey(createPrivateKey(text)).export({ type: "spki", format: "der" }).toString("base64");
  if (text.includes("BEGIN PUBLIC KEY")) return createPublicKey(text).export({ type: "spki", format: "der" }).toString("base64");
  return text;
}

/** Signs the manifest's bytes with an Ed25519 private key (PKCS8 PEM). The signature is base64. */
export function signManifest(manifestText, privateKeyPem) {
  return sign(null, Buffer.from(manifestText, "utf8"), createPrivateKey(privateKeyPem)).toString("base64");
}

/** Whether the signature (base64) is the key's over the manifest's bytes. */
export function verifyManifest(manifestText, signatureBase64, publicKeyB64) {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64.trim(), "base64"), format: "der", type: "spki" });
    return verify(null, Buffer.from(manifestText, "utf8"), key, Buffer.from(signatureBase64.trim(), "base64"));
  } catch {
    return false;
  }
}

/** The files of a manifest compared with the files in a build: what differs, what is missing and what is not in the manifest. */
export function compareWithDisk(manifestText, { distDir, publicDir }) {
  const manifest = JSON.parse(manifestText);
  const actual = collectFiles({ distDir, publicDir });
  const differ = Object.keys(manifest.files).filter((name) => name in actual && actual[name] !== manifest.files[name]);
  const missing = Object.keys(manifest.files).filter((name) => !(name in actual));
  const extra = Object.keys(actual).filter((name) => !(name in manifest.files));
  return { differ, missing, extra, ok: differ.length + missing.length + extra.length === 0 };
}

/** Fetches every file of a manifest from a live origin and says which do not hash as the manifest says. */
export async function compareWithOrigin(manifestText, origin, fetchImpl = fetch) {
  const manifest = JSON.parse(manifestText);
  const bad = [];
  const names = Object.keys(manifest.files);
  let next = 0;
  async function worker() {
    while (next < names.length) {
      const name = names[next++];
      try {
        const response = await fetchImpl(`${origin}/${name}`, { cache: "no-store" });
        if (!response.ok) bad.push({ name, reason: `status ${response.status}` });
        else if (integrityOf(Buffer.from(await response.arrayBuffer())) !== manifest.files[name]) bad.push({ name, reason: "differs" });
      } catch (error) {
        bad.push({ name, reason: String(error) });
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return { bad, ok: bad.length === 0 };
}

/** The hash two builds are compared by: sha256 of the manifest's exact bytes, in hex. The manifest names the commit, the sequence and every file's sha384. */
export function manifestHash(manifestText) {
  return createHash("sha256").update(manifestText, "utf8").digest("hex");
}

/** Two manifests compared: the commit and sequence they name, and the files that differ, that only one holds. */
export function compareManifests(ours, theirs) {
  const a = JSON.parse(ours);
  const b = JSON.parse(theirs);
  const differ = Object.keys(a.files).filter((name) => name in b.files && a.files[name] !== b.files[name]);
  const onlyOurs = Object.keys(a.files).filter((name) => !(name in b.files));
  const onlyTheirs = Object.keys(b.files).filter((name) => !(name in a.files));
  const sameCommit = a.commit === b.commit && a.sequence === b.sequence;
  return { sameCommit, differ, onlyOurs, onlyTheirs, ok: sameCommit && differ.length + onlyOurs.length + onlyTheirs.length === 0 && manifestHash(ours) === manifestHash(theirs) };
}

/**
 * Whether a manifest taken from an origin names a commit the public source can rebuild. The origin's text is untrusted: the commit
 * must be a full sha that is on the main branch, and the sequence must be that commit's own time, so a manifest that was written
 * for something other than a build of that commit (a preview, a hand-made file) is refused before anything is built from it.
 * `commitTime(sha)` gives the commit's time in seconds, or null when the repository has no such commit; `onMain(sha)` says whether
 * main contains it.
 */
export function checkServedManifest(manifestText, { commitTime, onMain }) {
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    return { ok: false, reason: "the served manifest is not JSON" };
  }
  if (!manifest || manifest.app !== "thecord" || typeof manifest.files !== "object" || manifest.files === null) return { ok: false, reason: "the served file is not a TheCord build manifest" };
  if (typeof manifest.commit !== "string" || !/^[0-9a-f]{40}$/.test(manifest.commit)) return { ok: false, reason: "the served manifest names no full commit sha" };
  const time = commitTime(manifest.commit);
  if (time === null) return { ok: false, reason: `commit ${manifest.commit} is not in the public repository` };
  if (!onMain(manifest.commit)) return { ok: false, reason: `commit ${manifest.commit} is not on main` };
  if (String(manifest.sequence) !== String(time)) return { ok: false, reason: `the served sequence ${manifest.sequence} is not the time of commit ${manifest.commit} (${time})` };
  return { ok: true, commit: manifest.commit, sequence: time };
}

/** The signing gate: the manifest rebuilt from public source and the one served must be the same bytes (the same sha256). */
export function requireSameManifest(rebuiltText, servedText) {
  const rebuilt = manifestHash(rebuiltText);
  const served = manifestHash(servedText);
  return rebuilt === served ? { ok: true, hash: rebuilt } : { ok: false, rebuilt, served, reason: "the served manifest is not what the commit builds" };
}
