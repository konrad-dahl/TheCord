#!/usr/bin/env node
// The two checks the signing workflow (.github/workflows/manifest.yml) makes around the rebuild of the served commit. The manifest
// an origin serves is untrusted; nothing is signed that public source does not build.
//   node scripts/check-served-build.mjs commit --manifest <served manifest> [--branch origin/main]
//        refuses unless the manifest names a full commit sha that is on the branch, in this clone, with its own time as sequence;
//        prints the sha
//   node scripts/check-served-build.mjs same --rebuilt <manifest we built> --served <manifest the origin serves>
//        refuses unless the two are the same bytes; prints the hash
// Exit 0 is accepted, 1 is refused.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkServedManifest, requireSameManifest } from "./lib/manifest.mjs";

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

function refuse(message) {
  console.error(`REFUSED: ${message}`);
  process.exit(1);
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

const mode = process.argv[2];
if (mode === "commit") {
  const branch = option("branch", "origin/main");
  const result = checkServedManifest(readFileSync(option("manifest"), "utf8"), {
    commitTime: (sha) => {
      try {
        return git("show", "-s", "--format=%ct", `${sha}^{commit}`);
      } catch {
        return null;
      }
    },
    onMain: (sha) => {
      try {
        execFileSync("git", ["merge-base", "--is-ancestor", sha, branch], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    },
  });
  if (!result.ok) refuse(result.reason);
  console.log(result.commit);
} else if (mode === "same") {
  const result = requireSameManifest(readFileSync(option("rebuilt"), "utf8"), readFileSync(option("served"), "utf8"));
  if (!result.ok) refuse(`${result.reason}: rebuilt ${result.rebuilt}, served ${result.served}`);
  console.log(result.hash);
} else {
  refuse("say `commit` or `same`");
}
