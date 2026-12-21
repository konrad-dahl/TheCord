#!/usr/bin/env node
// Rebuilds one commit of TheCord from nothing and prints the hash of the manifest it produces, so a second party can check
// that their build is the one the owner signed (docs/verify-build.md).
//   node scripts/reproduce-build.mjs --commit <sha> --clerk-key <pk_live_...> [--repo <url or path>] [--work <dir>]
//        [--against <manifest file or https address>]   compare with a published manifest; exit 1 when it is not the same
//        [--sign-key <private key file>]                 sign the rebuilt manifest with your own Ed25519 key (scripts/manifest-keygen.mjs)
//        [--modules-from <dir>]                          copy this node_modules instead of running `pnpm install`
// The commit is cloned from --repo (default: the repository this script is in) into <work>/src, which must not exist yet, and
// built there with a fixed environment, as Dockerfile.deploy builds it: `pnpm install --frozen-lockfile`, the chat client build
// (scripts/build-chat-client.mjs), `prisma generate`, `next build`, then scripts/build-manifest.mjs. The manifest, and the signature when --sign-key is given, land in <work>/out.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KEY_FILE, MANIFEST_FILE, SIGNATURE_FILE, compareManifests, manifestHash, publicKeyBase64, signManifest, verifyManifest } from "./lib/manifest.mjs";

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const commit = option("commit");
const clerkKey = option("clerk-key");
const repo = option("repo") ?? path.resolve(here, "..");
const work = path.resolve(option("work", path.join(process.env.TMPDIR || "/tmp", `thecord-rebuild-${(commit || "").slice(0, 12)}`)));
const src = path.join(work, "src");
const out = path.join(work, "out");

if (!/^[0-9a-f]{40}$/i.test(commit || "")) fail("Pass --commit <the full 40-character sha of the commit to rebuild>");
if (!/^pk_(live|test)_/.test(clerkKey || "")) fail("Pass --clerk-key: the publishable key (pk_live_...) the build was made with. It is public: it is in the main site's page (docs/verify-build.md)");
if (existsSync(src)) fail(`${src} already exists: pass a --work folder that holds no earlier build`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) fail(`${command} ${args.join(" ")} failed (${result.status ?? result.signal})`);
}

mkdirSync(work, { recursive: true });
run("git", ["clone", "--quiet", "--no-checkout", repo, src]);
run("git", ["checkout", "--quiet", "--detach", commit], { cwd: src });
const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: src, encoding: "utf8" }).trim();
if (head !== commit.toLowerCase()) fail(`The checkout is ${head}, not ${commit}`);
const sequence = execFileSync("git", ["show", "-s", "--format=%ct", "HEAD"], { cwd: src, encoding: "utf8" }).trim();

if (option("modules-from")) cpSync(path.resolve(option("modules-from")), path.join(src, "node_modules"), { recursive: true, verbatimSymlinks: true });
else run("pnpm", ["install", "--frozen-lockfile"], { cwd: src });

// What goes into the build is this and nothing from the machine's own environment: the commit, its time, the public Clerk key.
// Dockerfile.deploy builds with the same three and the same steps.
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: clerkKey,
  SOURCE_COMMIT: head,
  SOURCE_SEQUENCE: sequence,
};
run(process.execPath, ["scripts/build-chat-client.mjs"], { cwd: src, env });
run(process.execPath, [path.join("node_modules", "prisma", "build", "index.js"), "generate"], { cwd: src, env });
run(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "build"], { cwd: src, env });
run(process.execPath, ["scripts/build-manifest.mjs", "--out", out], { cwd: src, env });

const manifestPath = path.join(out, MANIFEST_FILE);
const manifest = readFileSync(manifestPath, "utf8");
const hash = manifestHash(manifest);
console.log(`\nnode ${process.version}, commit ${head}, sequence ${sequence}, ${Object.keys(JSON.parse(manifest).files).length} files`);
console.log(`manifest sha256: ${hash}`);

if (option("sign-key")) {
  const pem = readFileSync(option("sign-key"), "utf8");
  const signature = signManifest(manifest, pem);
  const publicKey = publicKeyBase64(pem);
  if (!verifyManifest(manifest, signature, publicKey)) fail("The signature does not verify");
  writeFileSync(path.join(out, SIGNATURE_FILE), signature + "\n");
  writeFileSync(path.join(out, KEY_FILE), publicKey + "\n");
  console.log(`signed with public key ${publicKey}: ${path.join(out, SIGNATURE_FILE)}`);
}

if (option("against")) {
  const source = option("against");
  const published = /^https?:\/\//.test(source) ? await (await fetch(source, { cache: "no-store" })).text() : readFileSync(source, "utf8");
  const result = compareManifests(manifest, published);
  console.log(`published manifest sha256: ${manifestHash(published)}`);
  if (result.ok) console.log("MATCH: your build is the published build, byte for byte");
  else {
    console.log("NO MATCH");
    if (!result.sameCommit) console.log("  the published manifest names another commit or sequence");
    for (const [label, names] of [["differ", result.differ], ["only in yours", result.onlyOurs], ["only in the published one", result.onlyTheirs]]) {
      if (names.length) console.log(`  ${label} (${names.length}): ${names.slice(0, 20).join(", ")}`);
    }
    process.exit(1);
  }
}
console.log(`files are in ${out}; the work folder ${work} can be deleted`);
