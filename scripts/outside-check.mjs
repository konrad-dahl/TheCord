#!/usr/bin/env node
// The outside check of the chat origin (docs/build-verification.md, "The outside check"). It runs on GitHub's machines every few
// minutes (.github/workflows/outside-check.yml) and by hand from any machine with a clone of this repository:
//   node scripts/outside-check.mjs [--origin https://chat.thecord.konradsystems.se]
// It reads only: it asks the origin for its files the way several browsers would, takes the owner's key from the README of this
// clone (never from the origin), reads the signed builds from the `build-*` tags, and prints a verdict:
//   GOOD        the origin serves a build the owner signed and Rekor holds, every file as signed
//   PENDING     a new build is not signed yet, inside the hard limit (scripts/lib/outside-limits.json), or its signature is on the way
//   MISMATCH    something differs, or a limit has run out (the lines say what)
//   UNVERIFIED  GitHub, Rekor or the network could not be reached: never a mismatch
// Exit 0 for GOOD and PENDING, 1 for MISMATCH, and for UNVERIFIED 0 with a warning until twelve runs in a row could not look (blindRuns), then 3
// (a red scheduled run mails the owner, and a bad hour at GitHub must not mean a mail every five minutes). A mismatch is looked at twice, --confirm-seconds apart, before it counts.
// Options: --state <file> (the incident book, read and written), --out <file> (the result as JSON), --readme, --branch (default
// origin/main), --repo owner/name (to ask GitHub when the build was deployed; GITHUB_TOKEN is used when set), --key and
// --rekor-key (a test's own; the default is the README's key and Sigstore's), --no-github, --confirm-seconds, --main-origin (where the chat origin sends the site's own files; default the chat origin without `chat.`).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { LIMITS, assess, describe, exitCode, gatherServed, nextState, ownerKeyFromReadme, trustedBuilds } from "./lib/outside-check.mjs";
import { checkServedManifest } from "./lib/manifest.mjs";
import { REKOR_PUBLIC_KEY } from "./lib/rekor.mjs";

function option(args, name, fallback) {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
}

/** The signed builds the tags hold, newest first by the sequence in the tag's name; only the newest few are read. */
export function readTags(cwd, limit = 6) {
  const names = git(cwd, "tag", "--list", "build-*")
    .split("\n")
    .filter((name) => /^build-\d+$/.test(name))
    .sort((a, b) => Number(b.slice(6)) - Number(a.slice(6)))
    .slice(0, limit);
  const show = (name, file) => {
    try {
      return git(cwd, "show", `${name}:build/${file}`);
    } catch {
      return null;
    }
  };
  return names.map((name) => ({
    name,
    manifest: show(name, "build-manifest.json"),
    signature: show(name, "build-manifest.sig"),
    log: show(name, "build-log.json"),
    time: Number(git(cwd, "log", "-1", "--format=%ct", name).trim()),
  }));
}

/** When GitHub says the Deploy workflow finished for this commit, or null (no run, no answer). */
export async function deployTime({ repo, commit, token, fetchImpl = fetch }) {
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/deploy.yml/runs?head_sha=${commit}&status=success&per_page=3`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "thecord-outside-check", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const runs = (await response.json()).workflow_runs ?? [];
    const times = runs.map((run) => Date.parse(run.updated_at)).filter(Number.isFinite);
    return times.length ? Math.max(...times) : null;
  } catch {
    return null;
  }
}

export async function runOnce({ args, now = Date.now(), fetchImpl = fetch, previous }) {
  const cwd = process.cwd();
  const origin = (option(args, "origin", "https://chat.thecord.konradsystems.se")).replace(/\/+$/, "");
  const key = option(args, "key") ?? ownerKeyFromReadme(readFileSync(option(args, "readme", "README.md"), "utf8"));
  const rekorKey = option(args, "rekor-key", REKOR_PUBLIC_KEY);
  const branch = option(args, "branch", "origin/main");
  const repo = option(args, "repo", process.env.GITHUB_REPOSITORY || "konrad-dahl/TheCord");
  const mainOrigin = option(args, "main-origin", origin.replace("//chat.", "//"));
  const served = await gatherServed({ origin, mainOrigin, fetchImpl });
  const trusted = await trustedBuilds(readTags(cwd), key, rekorKey);
  let commit = null;
  try {
    commit = JSON.parse(served.published.manifest.text).commit;
  } catch {
    commit = null;
  }
  const deployed = commit && /^[0-9a-f]{40}$/.test(commit) && !args.includes("--no-github") ? await deployTime({ repo, commit, token: process.env.GITHUB_TOKEN, fetchImpl }) : null;
  const firstSeen = (sha) => (previous?.firstSeen?.[sha] ? Date.parse(previous.firstSeen[sha]) : null);
  const commitOnMain = (manifest) =>
    checkServedManifest(JSON.stringify(manifest), {
      commitTime: (sha) => {
        try {
          return git(cwd, "show", "-s", "--format=%ct", `${sha}^{commit}`).trim();
        } catch {
          return null;
        }
      },
      onMain: (sha) => {
        try {
          execFileSync("git", ["merge-base", "--is-ancestor", sha, branch], { cwd, stdio: "ignore" });
          return true;
        } catch {
          return false;
        }
      },
    });
  const result = await assess({ served, trusted, key, rekorKey, now, commitOnMain, startedAt: () => deployed, firstSeen });
  return { ...result, origin, checkedAt: new Date(now).toISOString() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const statePath = option(args, "state");
  const previous = statePath && existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
  const confirm = Number(option(args, "confirm-seconds", LIMITS.confirmSeconds));
  let result;
  try {
    result = await runOnce({ args, previous });
    if (result.verdict === "mismatch" && confirm > 0) {
      console.log(describe(result));
      console.log(`A difference: looking again in ${confirm} s before it counts.`);
      await new Promise((resolve) => setTimeout(resolve, confirm * 1000));
      const second = await runOnce({ args, previous });
      result = second.verdict === "mismatch" ? { ...second, confirmed: true } : { ...second, notes: [...second.notes, "the first look found a difference that the second did not (a deploy in progress, or a fluke)"] };
    }
  } catch (error) {
    // The check itself broke (the README or the tags could not be read, a bug): it could not look, which is not a mismatch
    result = { verdict: "unverified", findings: [], unreachable: [`the check itself failed: ${String(error?.message ?? error)}`], notes: [], checkedAt: new Date().toISOString() };
  }
  const { state, notify, changed } = nextState(previous, result);
  result.notify = notify;
  result.changed = changed;
  console.log(describe(result));
  if (statePath) writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
  if (option(args, "out")) writeFileSync(option(args, "out"), JSON.stringify(result, null, 2) + "\n");
  const code = exitCode(result, state);
  // A run that could not look ends green while it is a few: the warning is what shows on the run's page
  if (result.verdict === "unverified" && code === 0 && process.env.GITHUB_ACTIONS) console.log(`::warning title=Outside check could not verify::${result.unreachable.slice(0, 2).join("; ")} (${state.blind.runs} of ${LIMITS.blindRuns} runs in a row)`);
  process.exit(code);
}
