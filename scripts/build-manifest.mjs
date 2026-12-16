#!/usr/bin/env node
// Writes the build manifest of a finished `next build` and the hashes Next puts on its script tags.
//   node scripts/build-manifest.mjs [--dist .next] [--public public] [--out build-manifest] [--commit <sha>] [--sequence <n>]
// The commit is --commit, SOURCE_COMMIT or GITHUB_SHA, else `git rev-parse HEAD`; the sequence is --sequence, SOURCE_SEQUENCE,
// else the commit's time in seconds. A manifest with no commit or no sequence is refused: a worker pins the sequence, and an
// old signed build must never look newer than a new one.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MANIFEST_FILE, canonicalManifest, collectFiles, nextIntegrityManifest } from "./lib/manifest.mjs";

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

function git(...args) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

const distDir = path.resolve(option("dist", ".next"));
const publicDir = path.resolve(option("public", "public"));
const outDir = path.resolve(option("out", "build-manifest"));
const commit = option("commit", process.env.SOURCE_COMMIT || process.env.GITHUB_SHA || git("rev-parse", "HEAD"));
const sequence = Number(option("sequence", process.env.SOURCE_SEQUENCE || git("show", "-s", "--format=%ct", "HEAD")));

if (!existsSync(path.join(distDir, "static"))) throw new Error(`${distDir}/static does not exist: run next build first`);
if (!/^[0-9a-f]{7,64}$/i.test(commit)) throw new Error("No commit: pass --commit or set SOURCE_COMMIT");
if (!Number.isInteger(sequence) || sequence <= 0) throw new Error("No sequence: pass --sequence or set SOURCE_SEQUENCE");

const files = collectFiles({ distDir, publicDir: existsSync(publicDir) ? publicDir : null });
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, MANIFEST_FILE), canonicalManifest({ commit, sequence, files }));

// Next reads this file at start when `experimental.sri` is set (next.config.ts). Under Turbopack nothing writes it, so it is
// written here, into the build and into the standalone copy of it that the image runs.
const sri = nextIntegrityManifest(files);
for (const root of [distDir, path.join(distDir, "standalone", path.basename(distDir))]) {
  if (!existsSync(path.join(root, "server"))) continue;
  writeFileSync(path.join(root, "server", "subresource-integrity-manifest.json"), sri);
}
console.log(`${Object.keys(files).length} files, commit ${commit.slice(0, 12)}, sequence ${sequence}: ${path.join(outDir, MANIFEST_FILE)}`);
