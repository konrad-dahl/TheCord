#!/usr/bin/env node
// Records a signed build manifest in Sigstore's public Rekor log and writes the entry, with its inclusion proof, beside it:
//   node scripts/log-manifest.mjs --manifest build-manifest/build-manifest.json [--rekor https://rekor.sigstore.dev] [--rekor-key <base64 SPKI>]
// --rekor-key is the log's key the answer is checked against; it is Sigstore's own unless a test gives it another.
// It reads build-manifest.dsse.json (the signed envelope) and build-key from the manifest's folder, where sign-manifest.mjs
// wrote them, puts the envelope in the log, checks the proof it gets back exactly as the browser's worker will, and only then
// writes build-log.json. It holds no key and sends nothing secret: the log is public, and so is everything in the entry.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KEY_FILE, MANIFEST_FILE } from "./lib/manifest.mjs";
import { ENVELOPE_FILE, LOG_FILE, REKOR_PUBLIC_KEY, REKOR_URL, explainBuildLog, recordInRekor, verifyBuildLog } from "./lib/rekor.mjs";

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const manifestPath = path.resolve(option("manifest", `build-manifest/${MANIFEST_FILE}`));
const dir = path.dirname(manifestPath);
const manifest = readFileSync(manifestPath, "utf8");
const envelope = readFileSync(path.join(dir, ENVELOPE_FILE), "utf8").trim();
const key = readFileSync(path.join(dir, KEY_FILE), "utf8").trim();
const rekorUrl = option("rekor", REKOR_URL);
// The envelope must carry this very manifest: the log entry is for the bytes the key signed
if (Buffer.from(JSON.parse(envelope).payload, "base64").toString("utf8") !== manifest) throw new Error("The envelope is not for this manifest");
const rekorKey = option("rekor-key", REKOR_PUBLIC_KEY);
const text = await recordInRekor({ envelope, publicKeyBase64: key }, { rekorUrl, pauseMs: Number(process.env.REKOR_RETRY_PAUSE_MS ?? 2000) });
const build = { manifest, key };
if ((await verifyBuildLog(text, build, rekorKey)) !== "valid") throw new Error(`The log's answer does not verify: ${await explainBuildLog(text, build, rekorKey)}`);
writeFileSync(path.join(dir, LOG_FILE), text);
const entry = JSON.parse(text);
console.log(`logged in ${rekorUrl}: entry ${entry.uuid}, log index ${entry.logIndex}; the inclusion proof verifies`);
