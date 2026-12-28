#!/usr/bin/env node
// The two git tags of a release (.github/workflows/deploy.yml and manifest.yml, docs/build-verification.md):
//   signed-<sequence>  the signed set (manifest, signature, key and log entry) under build/, pushed before the server is asked to deploy
//   build-<sequence>   the same commit, pushed once that build is served: the outside check compares the origin with these
//   node scripts/release-tag.mjs push --tag signed|build --manifest build-manifest/build-manifest.json [--remote origin] [--rekor-key <base64 SPKI>]
//        refuses a set whose signature or log entry does not check. Safe to run again: a tag that already holds this manifest,
//        signed by this key and in the log, is kept. A tag that holds anything else is refused; no tag is ever moved.
//   node scripts/release-tag.mjs newer --manifest <file> [--remote origin] [--origin https://chat.example]
//        refuses when a newer build than this one has been served (a build-* tag, or the manifest the origin serves): a browser
//        that took the newer one refuses an older one, signed or not
// It runs in the clone it tags, holds no key, and reads only what sign-manifest.mjs and log-manifest.mjs wrote beside the manifest.
// Exit 0 is done, 1 is refused.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { KEY_FILE, MANIFEST_FILE, SIGNATURE_FILE, verifyManifest } from "./lib/manifest.mjs";
import { LOG_FILE, REKOR_PUBLIC_KEY, explainBuildLog, verifyBuildLog } from "./lib/rekor.mjs";

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

function refuse(message) {
  console.error(`REFUSED: ${message}`);
  process.exit(1);
}

function git(args, env) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, env: env ?? process.env });
}

const mode = process.argv[2];
const manifestPath = path.resolve(option("manifest", `build-manifest/${MANIFEST_FILE}`));
const dir = path.dirname(manifestPath);
const manifest = readFileSync(manifestPath, "utf8");
const sequence = Number(JSON.parse(manifest).sequence);
if (!Number.isSafeInteger(sequence) || sequence <= 0) refuse("the manifest names no sequence");
const remote = option("remote", "origin");
const rekorKey = option("rekor-key", REKOR_PUBLIC_KEY);

const exists = (tag) => git(["ls-remote", remote, `refs/tags/${tag}`]).trim() !== "";

/** Why a signed set may not be published, or null: the signature is the key's over the manifest, and the log holds it. */
async function problemWith(set) {
  const key = set.key.trim();
  if (!verifyManifest(set.manifest, set.signature, key)) return "the signature does not verify";
  const build = { manifest: set.manifest, key };
  if ((await verifyBuildLog(set.log, build, rekorKey)) !== "valid") return `the log entry does not check: ${await explainBuildLog(set.log, build, rekorKey)}`;
  return null;
}

function localSet() {
  const read = (name) => readFileSync(path.join(dir, name), "utf8");
  return { manifest, signature: read(SIGNATURE_FILE), key: read(KEY_FILE), log: read(LOG_FILE) };
}

/** The commit a tag on the remote names, after it has been found to hold this very build, signed and logged. */
async function commitHolding(tag, set) {
  git(["fetch", "--quiet", "--no-tags", remote, `refs/tags/${tag}`]);
  const commit = git(["rev-parse", "FETCH_HEAD^{commit}"]).trim();
  let held;
  try {
    const file = (name) => git(["show", `${commit}:build/${name}`]);
    held = { manifest: file(MANIFEST_FILE), signature: file(SIGNATURE_FILE), key: file(KEY_FILE), log: file(LOG_FILE) };
  } catch {
    refuse(`the tag ${tag} exists and holds no signed build with its log entry. It is not moved`);
  }
  if (held.manifest !== set.manifest) refuse(`the tag ${tag} exists and holds another manifest than this build's. It is not moved`);
  if (held.key.trim() !== set.key.trim()) refuse(`the tag ${tag} exists and is signed with another key. It is not moved`);
  const problem = await problemWith(held);
  if (problem) refuse(`the tag ${tag} exists and ${problem}. It is not moved`);
  return commit;
}

/** A commit on top of the checked-out one that holds the signed set under build/, made beside the working tree and its index. */
function signedCommit() {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "release-tag-"));
  const signer = { NAME: "build signer", EMAIL: "noreply@users.noreply.github.com" };
  const env = {
    ...process.env,
    GIT_INDEX_FILE: path.join(scratch, "index"),
    GIT_AUTHOR_NAME: signer.NAME,
    GIT_AUTHOR_EMAIL: signer.EMAIL,
    GIT_COMMITTER_NAME: signer.NAME,
    GIT_COMMITTER_EMAIL: signer.EMAIL,
  };
  try {
    git(["read-tree", "HEAD"], env);
    for (const name of [MANIFEST_FILE, SIGNATURE_FILE, KEY_FILE, LOG_FILE]) {
      const blob = git(["hash-object", "-w", "--no-filters", path.join(dir, name)], env).trim();
      git(["update-index", "--add", "--cacheinfo", `100644,${blob},build/${name}`], env);
    }
    const tree = git(["write-tree"], env).trim();
    return git(["commit-tree", tree, "-p", "HEAD", "-m", `Signed build manifest ${sequence}`], env).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function push(kind) {
  const set = localSet();
  const problem = await problemWith(set);
  if (problem) refuse(`nothing is tagged: ${problem}`);
  const tag = `${kind}-${sequence}`;
  if (exists(tag)) {
    await commitHolding(tag, set);
    console.log(`the tag ${tag} already holds this signed build: kept`);
    return;
  }
  let commit;
  if (kind === "signed") commit = signedCommit();
  else {
    if (!exists(`signed-${sequence}`)) refuse(`the tag signed-${sequence} is not on the repository: it is pushed before the build tag`);
    commit = await commitHolding(`signed-${sequence}`, set);
  }
  try {
    git(["push", "--quiet", remote, `${commit}:refs/tags/${tag}`]);
  } catch (error) {
    // Another run may have pushed it in between; then it has to hold this build, like any tag that is there already
    if (!exists(tag)) throw error;
    await commitHolding(tag, set);
  }
  console.log(`pushed the tag ${tag}`);
}

/** The highest sequence that has been served: the newest build-* tag, or what the origin serves now when it answers. */
async function newestServed(origin) {
  const tagged = git(["ls-remote", "--tags", remote, "refs/tags/build-*"])
    .split("\n")
    .map((line) => Number(/refs\/tags\/build-(\d+)$/.exec(line)?.[1] ?? 0));
  let newest = Math.max(0, ...tagged);
  if (origin) {
    // An origin that does not answer must not stop the release that may repair it: the tags still say what was served
    try {
      const response = await fetch(`${origin.replace(/\/+$/, "")}/.well-known/thecord/${MANIFEST_FILE}`, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const served = Number((await response.json()).sequence);
      if (Number.isSafeInteger(served)) newest = Math.max(newest, served);
    } catch (error) {
      console.log(`the origin gave no manifest (${error.message}): going by the build tags`);
    }
  }
  return newest;
}

if (mode === "push") {
  const kind = option("tag");
  if (kind !== "signed" && kind !== "build") refuse("say --tag signed or --tag build");
  await push(kind);
} else if (mode === "newer") {
  const newest = await newestServed(option("origin"));
  if (newest > sequence) {
    refuse(`build ${newest} has been served and is newer than this one (${sequence}). Browsers refuse to go back, signed or not. To undo a change, revert it on main: the revert is a newer build`);
  }
  console.log(`no newer build has been served (this one is ${sequence})`);
} else {
  refuse("say `push` or `newer`");
}
