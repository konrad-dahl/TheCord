#!/usr/bin/env node
// Checks a published build manifest:
//   node scripts/verify-manifest.mjs --manifest build-manifest.json --sig build-manifest.sig --key <public key, base64 or a file>
//        [--dist .next --public public]     every file of that build hashes as the manifest says, and none is missing or extra
//        [--origin https://chat.example]    every file that origin serves hashes as the manifest says
//        [--log build-log.json]             the Rekor log entry of that manifest (from a tag's build/ folder); an origin publishes its own
// Or, to take all three from a live origin and check its files as well:
//   node scripts/verify-manifest.mjs --origin https://chat.example --key <the key the project published>
// A signed build must also be in Sigstore's public Rekor log: the entry has to hold this manifest, signed by the key you pass, and
// its inclusion proof has to check against Rekor's key. A build with no entry, or with a proof that does not check, fails.
// --rekor-key <base64 SPKI> names another log's key (a test's own; Sigstore's is built in). --skip-log leaves that check out (only for a build made before the log was required).
// The key you pass is the one to trust. The one the origin publishes is only compared with it.
// --unsigned (with --origin) takes the manifest from the origin and checks only that its files hash as it says: the step that
// comes before signing, because the owner signs what is deployed (docs/build-verification.md).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { LOG_FILE, REKOR_PUBLIC_KEY, explainBuildLog, verifyBuildLog } from "./lib/rekor.mjs";
import { KEY_FILE, MANIFEST_FILE, SIGNATURE_FILE, compareWithDisk, compareWithOrigin, publicKeyBase64, verifyManifest } from "./lib/manifest.mjs";

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

async function text(source, fallback) {
  if (!source) return fallback;
  return existsSync(source) ? readFileSync(source, "utf8") : source;
}

const origin = option("origin")?.replace(/\/+$/, "");
let manifest;
let signature;
let log = null;
const skipLog = process.argv.includes("--skip-log");
const unsigned = process.argv.includes("--unsigned");
const given = option("key")?.trim();
const hasKey = Boolean(given) && !given.startsWith("--");
// The key is the person's own, checked before anything is fetched: an origin never supplies the key it is checked with.
if (!unsigned && !hasKey) throw new Error("Pass --key: the public key to check against");
const key = hasKey ? publicKeyBase64(await text(given)) : undefined;

if (option("manifest")) {
  manifest = readFileSync(option("manifest"), "utf8");
  signature = readFileSync(option("sig"), "utf8");
  if (option("log")) log = readFileSync(option("log"), "utf8");
} else if (origin) {
  const get = async (name) => {
    const response = await fetch(`${origin}/.well-known/thecord/${name}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`${name}: status ${response.status}`);
    return response.text();
  };
  manifest = await get(MANIFEST_FILE);
  if (!unsigned) {
    signature = await get(SIGNATURE_FILE);
    const published = (await get(KEY_FILE)).trim();
    if (published !== key) throw new Error("The key the origin publishes is not the key you pass");
    if (!skipLog) {
      const response = await fetch(`${origin}/.well-known/thecord/${LOG_FILE}`, { cache: "no-store" });
      log = response.ok ? await response.text() : null;
    }
  }
} else {
  throw new Error("Pass --manifest and --sig, or --origin");
}
if (unsigned && !origin) throw new Error("--unsigned needs --origin");

if (!unsigned && !verifyManifest(manifest, signature, key)) {
  console.error("SIGNATURE DOES NOT VERIFY");
  process.exit(1);
}
if (!unsigned && !skipLog) {
  const rekorKey = option("rekor-key", REKOR_PUBLIC_KEY);
  const problem = await explainBuildLog(log, { manifest, key }, rekorKey);
  if ((await verifyBuildLog(log, { manifest, key }, rekorKey)) !== "valid") {
    console.error(`NOT IN THE PUBLIC LOG: ${problem || "the entry does not verify"}`);
    process.exit(1);
  }
  console.log(`in Rekor's public log: entry ${JSON.parse(log).uuid}, and its inclusion proof verifies`);
}
const parsed = JSON.parse(manifest);
console.log(`${unsigned ? "not checked for a signature" : "signature verifies"}: commit ${String(parsed.commit).slice(0, 12)}, sequence ${parsed.sequence}, ${Object.keys(parsed.files).length} files`);

let failed = false;
if (option("dist")) {
  const result = compareWithDisk(manifest, { distDir: path.resolve(option("dist")), publicDir: option("public") ? path.resolve(option("public")) : null });
  if (!result.ok) failed = true;
  console.log(result.ok ? "the build folder matches" : `the build folder differs: ${JSON.stringify(result)}`);
}
if (origin) {
  const result = await compareWithOrigin(manifest, origin);
  if (!result.ok) failed = true;
  console.log(result.ok ? "the origin serves the manifest's files" : `the origin differs: ${JSON.stringify(result.bad.slice(0, 20))}`);
}
process.exit(failed ? 1 : 0);
