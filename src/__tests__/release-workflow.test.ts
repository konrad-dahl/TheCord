// @vitest-environment node
// The release (.github/workflows/deploy.yml, and manifest.yml by hand): a build is signed and in the public log before the server
// is asked to run it, and a build that differs stops it. The workflows' own shell runs here (workflow-runner.ts) against a bare
// git repository, a transparency log in memory and a server stand-in; only the image build, ssh and the network are replaced.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain scripts
import { canonicalManifest, generateKeyPair, integrityOf, signManifest, verifyManifest } from "../../scripts/lib/manifest.mjs";
// @ts-expect-error plain scripts
import { verifyBuildLog } from "../../scripts/lib/rekor.mjs";
// @ts-expect-error plain scripts
import { TestRekorLog } from "../../scripts/lib/rekor-test-log.mjs";
// @ts-expect-error plain scripts
import { assess, gatherServed, trustedBuilds } from "../../scripts/lib/outside-check.mjs";
// @ts-expect-error plain scripts
import { readTags } from "../../scripts/outside-check.mjs";
import { fakeRekor } from "./fake-rekor";
import { needsOf, readWorkflow, runWorkflow, type Job } from "./workflow-runner";

const root = path.resolve(__dirname, "../..");
const deploy = readWorkflow(path.join(root, ".github/workflows/deploy.yml"));
const byHand = readWorkflow(path.join(root, ".github/workflows/manifest.yml"));
const stepNames = (job: Job) => job.steps.map((step) => step.name ?? step.uses!.split("@")[0]);
const scripts = (job: Job) => job.steps.map((step) => step.run ?? "").join("\n");

describe("the order the release workflow is written in", () => {
  it("asks the server to deploy only after two builds agreed and the build was signed, logged and tagged", () => {
    const { build, compare, sign, deploy: release } = deploy.jobs;
    expect(Object.keys(deploy.jobs)).toEqual(["build", "compare", "sign", "deploy"]);
    expect(build.strategy?.matrix).toEqual({ run: ["a", "b"] });
    expect([needsOf(compare), needsOf(sign), needsOf(release)]).toEqual([["build"], ["compare"], ["sign"]]);
    expect(scripts(compare)).toContain("cmp build-manifest-a.json build-manifest-b.json");
    const order = stepNames(sign);
    expect(order.indexOf("Sign")).toBeLessThan(order.indexOf("Record in Rekor's public log"));
    expect(order.indexOf("Record in Rekor's public log")).toBeLessThan(order.indexOf("Push the tag signed-<sequence>"));
    expect(Object.entries(deploy.jobs).filter(([, job]) => /ssh [^\n]*"deploy /.test(scripts(job))).map(([id]) => id)).toEqual(["deploy"]);
    // Nothing lets a later job or step run over an earlier failure; the one condition on a step only prints what to do
    for (const job of Object.values(deploy.jobs)) {
      expect(job["continue-on-error"]).toBeUndefined();
      for (const step of job.steps) {
        expect(step["continue-on-error"], step.name).toBeUndefined();
        if (step.if) expect([step.if, step.run?.includes("ssh ")]).toEqual(["failure()", false]);
      }
    }
    expect([compare.if, sign.if, release.if]).toEqual([undefined, undefined, undefined]);
  });

  it("pushes the build tag, which the outside check reads, as the last thing after the new version was checked", () => {
    for (const job of [deploy.jobs.deploy, byHand.jobs.sign]) {
      const order = stepNames(job);
      const tagged = order.indexOf("Push the tag build-<sequence>");
      expect(tagged).toBeGreaterThan(Math.max(order.indexOf("Hand the log entry and the signature to the server"), order.findIndex((name) => /is served|now serves/.test(name))));
      expect(job.steps.slice(0, tagged).some((step) => step.run?.includes("--tag build"))).toBe(false);
    }
  });

  it("releases a push to main only, gives the signing key to the signing step only, and builds in the image the server builds in", () => {
    expect(deploy.jobs.build.if).toBe("github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push'");
    for (const workflow of [deploy, byHand]) {
      const holders = Object.values(workflow.jobs).flatMap((job) => job.steps).filter((step) => JSON.stringify(step).includes("BUILD_MANIFEST_SIGNING_KEY"));
      expect(holders.map((step) => step.name)).toEqual(["Sign"]);
    }
    expect(JSON.stringify([deploy.jobs.build, deploy.jobs.compare])).not.toContain("secrets.");
    const image = /^ARG NODE_IMAGE=(\S+)$/m.exec(readFileSync(path.join(root, "Dockerfile.deploy"), "utf8"))![1];
    expect(deploy.jobs.build.container?.image).toBe(image);
    expect(byHand.jobs.rebuild.container?.image).toBe(image);
  });

  it("signs by hand only: a release signs its own build", () => {
    expect(Object.keys(byHand.on)).toEqual(["workflow_dispatch"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------
const ORIGIN = "https://chat.release.test";
const owner = generateKeyPair();
const log = new TestRekorLog();
const rekor = fakeRekor(log);
let rekorUrl: string;
let realTools: { node: string; curl: string };

beforeAll(async () => {
  rekorUrl = await rekor.start();
  realTools = { node: process.execPath, curl: execFileSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).trim() };
});
afterAll(async () => {
  await rekor.stop();
});

/** The files a commit builds. The workflows' two builds and the server's image build all make these. */
const filesOf = (commit: string, extra = ""): Record<string, string> => ({
  "chat-shell.html": `<!doctype html><html><body><div id="root"></div><!-- ${commit} --></body></html>`,
  "chat-sw.js": "the worker",
  "_next/static/app.js": `app of ${commit}${extra}`,
});

/** Stands in for scripts/reproduce-build.mjs: the manifest of a commit. FAKE_DIFFERS names a run whose build comes out otherwise. */
const FAKE_BUILD = `
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
const option = (name) => process.argv[process.argv.indexOf("--" + name) + 1];
const { canonicalManifest, integrityOf } = await import(path.resolve("scripts/lib/manifest.mjs"));
const commit = option("commit");
const extra = process.env.FAKE_DIFFERS && option("work").endsWith("-" + process.env.FAKE_DIFFERS) ? " built otherwise" : "";
const files = (${filesOf.toString()})(commit, extra);
const sequence = Number(execFileSync("git", ["show", "-s", "--format=%ct", commit], { encoding: "utf8" }).trim());
mkdirSync(path.join(option("work"), "out"), { recursive: true });
writeFileSync(path.join(option("work"), "out/build-manifest.json"), canonicalManifest({ commit, sequence, files: Object.fromEntries(Object.entries(files).map(([n, b]) => [n, integrityOf(Buffer.from(b))])) }));
`;

// Turns the addresses of the origin under test into the local one, for the two programs that ask it
const TO_LOCAL = `n=$#; while [ "$n" -gt 0 ]; do a=$1; shift; case "$a" in ${ORIGIN}*) a="$FAKE_ORIGIN\${a#${ORIGIN}}";; esac; set -- "$@" "$a"; n=$((n-1)); done`;
const BIN: Record<string, () => string> = {
  "apt-get": () => "exit 0",
  corepack: () => "exit 0",
  // The one argument after user@host is the command; what ssh would carry on stdin goes along
  ssh: () => `for command; do :; done\ncommand=$(printf %s "$command" | tr ' ' '+')\nexec "${realTools.curl}" --silent --show-error --fail-with-body --data-binary @- "$FAKE_SERVER/ssh?command=$command"`,
  curl: () => `${TO_LOCAL}\nexec "${realTools.curl}" "$@"`,
  node: () =>
    `case "$1" in\n` +
    `  scripts/reproduce-build.mjs) shift; exec "${realTools.node}" "$FAKE_BUILD" "$@" ;;\n` +
    `  scripts/log-manifest.mjs) ${TO_LOCAL}; exec "${realTools.node}" "$@" --rekor "$FAKE_REKOR" --rekor-key "$FAKE_REKOR_KEY" ;;\n` +
    `  scripts/verify-manifest.mjs|scripts/release-tag.mjs) ${TO_LOCAL}; exec "${realTools.node}" "$@" --rekor-key "$FAKE_REKOR_KEY" ;;\n` +
    `  *) exec "${realTools.node}" "$@" ;;\nesac`,
};

interface Published {
  manifest?: string;
  signature?: string;
  log?: string;
}

/**
 * The server. `script: "today"` publishes the manifest alone and swaps, and its signature and log entry arrive over the second key.
 * `script: "new"` is what the deploy script has to do: verify the signed tag, refuse a differing image before it migrates, publish
 * the signed set just before the swap. Both take `log` and `sign` as the forced command thecord-manifest-sig does.
 */
class Server_ {
  script: "today" | "new" = "today";
  /** Added to a file of the image the server builds, so it is not what the workflow built */
  imageDiffers = "";
  published: Published = {};
  served: Record<string, string> = {};
  events: string[] = [];
  /** What was on the repository at the moment the server was asked to deploy */
  atDeploy: { tags: Record<string, string>; signed: Record<string, string> } | null = null;
  beforeSwap: () => Promise<void> = async () => undefined;

  constructor(
    private dir: string,
    private remote: string,
    private env: Record<string, string>,
  ) {}

  private git(cwd: string, ...args: string[]) {
    return execFileSync("git", args, { cwd, env: this.env as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  }

  private image(clone: string, commit: string) {
    const files = filesOf(commit, this.imageDiffers);
    const sequence = Number(this.git(clone, "show", "-s", "--format=%ct", commit));
    const manifest: string = canonicalManifest({ commit, sequence, files: Object.fromEntries(Object.entries(files).map(([n, b]) => [n, integrityOf(Buffer.from(b))])) });
    return { files, manifest, sequence };
  }

  async deploy(commit: string): Promise<string | null> {
    const clone = mkdtempSync(path.join(this.dir, "server-"));
    this.git(this.dir, "clone", "--quiet", this.remote, clone);
    const tags = tagsOf(this.remote, this.env);
    const { files, manifest, sequence } = this.image(clone, commit);
    const tagged = (name: string) => {
      try {
        return this.git(clone, "show", `signed-${sequence}:build/${name}`);
      } catch {
        return "";
      }
    };
    const names = ["build-manifest.json", "build-manifest.sig", "build-key", "build-log.json"];
    this.atDeploy = { tags, signed: Object.fromEntries(names.map((name) => [name, tagged(name)])) };
    if (this.script === "today") {
      this.events.push("migrate");
      this.published = { manifest };
      this.served = files;
      return null;
    }
    // The server's own copy of the verifier and its own copy of the owner's key: nothing of the commit or the tag vouches for itself
    const held = path.join(clone, "held");
    mkdirSync(held);
    for (const name of names) writeFileSync(path.join(held, name), tagged(name));
    const node = (...args: string[]) => execFileSync(realTools.node, args, { cwd: clone, env: this.env as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    try {
      node(path.join(root, "scripts/verify-manifest.mjs"), "--manifest", path.join(held, "build-manifest.json"), "--sig", path.join(held, "build-manifest.sig"), "--log", path.join(held, "build-log.json"), "--key", owner.publicKeyBase64, "--rekor-key", log.publicKeyBase64);
      if (node(path.join(root, "scripts/check-served-build.mjs"), "commit", "--manifest", path.join(held, "build-manifest.json")).trim() !== commit) return "the signed tag is of another commit";
    } catch {
      return "the signed tag does not verify";
    }
    this.events.push("verified the signed tag");
    if (tagged("build-manifest.json") !== manifest) return "the image differs from the signed manifest";
    this.events.push("migrate");
    await this.beforeSwap();
    this.published = { manifest, log: tagged("build-log.json"), signature: tagged("build-manifest.sig") };
    this.events.push("published");
    this.served = files;
    return null;
  }

  async command(command: string, input: string): Promise<string | null> {
    this.events.push(command.startsWith("deploy ") ? "deploy" : command);
    if (command.startsWith("deploy ")) return this.deploy(command.slice("deploy ".length));
    const manifest = this.published.manifest ?? "";
    if (command === "log") {
      if ((await verifyBuildLog(input, { manifest, key: owner.publicKeyBase64 }, log.publicKeyBase64)) !== "valid") return "the entry is not for the served manifest";
      this.published.log = input;
    } else if (command === "sign") {
      if (!verifyManifest(manifest, input, owner.publicKeyBase64)) return "the signature is not for the served manifest";
      this.published.signature = input;
    } else return "no such command";
    return null;
  }

  /** The answer to a request of the origin, or of the ssh stand-in. */
  listen(): Promise<{ server: Server; url: string }> {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://server");
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", async () => {
        if (url.pathname === "/ssh") {
          const refused = await this.command(url.searchParams.get("command")!, Buffer.concat(chunks).toString());
          res.statusCode = refused ? 500 : 200;
          return res.end(refused ? `${refused}\n` : "");
        }
        const published: Record<string, string | undefined> = {
          "build-manifest.json": this.published.manifest,
          "build-manifest.sig": this.published.signature,
          "build-log.json": this.published.log,
          "build-key": `${owner.publicKeyBase64}\n`,
        };
        const name = url.pathname.replace("/.well-known/thecord/", "");
        const body = url.pathname.startsWith("/.well-known/thecord/") ? published[name] : this.served[url.pathname === "/servers" || url.pathname === "/en/servers" ? "chat-shell.html" : url.pathname.slice(1)];
        res.statusCode = body === undefined ? 404 : 200;
        res.end(body ?? "");
      });
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
  }
}

function tagsOf(remote: string, env: Record<string, string>): Record<string, string> {
  const out = execFileSync("git", ["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/tags"], { cwd: remote, env: env as NodeJS.ProcessEnv, encoding: "utf8" });
  return Object.fromEntries(out.split("\n").filter(Boolean).map((line) => line.split(" ") as [string, string]));
}

let dir: string;
let remote: string;
let work: string;
let env: Record<string, string>;
let server: Server_;
let listening: Server;
let serverUrl: string;
let clock: number;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: env as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A commit on main, later than the one before, so it has a higher sequence. */
function push(message: string): string {
  clock += 60;
  writeFileSync(path.join(work, "change"), message);
  git(work, "add", "-A");
  env.GIT_COMMITTER_DATE = env.GIT_AUTHOR_DATE = `${clock} +0000`;
  git(work, "commit", "--quiet", "-m", message);
  delete env.GIT_COMMITTER_DATE;
  delete env.GIT_AUTHOR_DATE;
  git(work, "push", "--quiet", "origin", "main");
  return git(work, "rev-parse", "HEAD");
}
const sequenceOf = (commit: string) => Number(git(work, "show", "-s", "--format=%ct", commit));

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "release-"));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(dir, "home"));
  for (const [name, script] of Object.entries(BIN)) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${script()}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  writeFileSync(path.join(dir, "fake-build.mjs"), FAKE_BUILD);
  env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: path.join(dir, "home"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "a person",
    GIT_AUTHOR_EMAIL: "person@example.test",
    GIT_COMMITTER_NAME: "a person",
    GIT_COMMITTER_EMAIL: "person@example.test",
    FAKE_BUILD: path.join(dir, "fake-build.mjs"),
    FAKE_REKOR: rekorUrl,
    FAKE_REKOR_KEY: log.publicKeyBase64,
    REKOR_RETRY_PAUSE_MS: "1",
  };
  remote = path.join(dir, "remote.git");
  work = path.join(dir, "work");
  mkdirSync(remote);
  git(remote, "init", "--quiet", "--bare", "--initial-branch=main");
  git(dir, "clone", "--quiet", remote, work);
  git(work, "checkout", "--quiet", "-B", "main");
  cpSync(path.join(root, "scripts"), path.join(work, "scripts"), { recursive: true });
  mkdirSync(path.join(work, "public"));
  cpSync(path.join(root, "public/chat-sw.js"), path.join(work, "public/chat-sw.js"));
  clock = Math.floor(Date.parse("2026-12-28T10:00:00Z") / 1000);
  server = new Server_(dir, remote, env);
  ({ server: listening, url: serverUrl } = await server.listen());
  env.FAKE_SERVER = serverUrl;
  env.FAKE_ORIGIN = serverUrl;
});
afterEach(async () => {
  await new Promise((resolve) => listening.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

const secrets = () => ({
  "secrets.BUILD_MANIFEST_SIGNING_KEY": owner.privateKeyPem,
  "secrets.DEPLOY_KEY": "deploy key",
  "secrets.SIGN_PLACE_KEY": "sign key",
  "secrets.DEPLOY_HOST": "server.test",
  "secrets.DEPLOY_HOST_KEY": "ssh-ed25519 AAAA",
  "secrets.DEPLOY_USER": "deployer",
});

const release = (commit: string) =>
  runWorkflow(deploy, {
    dir,
    remote,
    env,
    values: {
      ...secrets(),
      "github.event.workflow_run.head_sha": commit,
      "vars.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY": "pk_test_x",
      "vars.SIGN_ORIGIN || 'https://thecord.konradsystems.se'": ORIGIN,
    },
  });

const signByHand = () => runWorkflow(byHand, { dir, remote, env, values: { ...secrets(), "inputs.origin": ORIGIN, "vars.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY": "pk_test_x" } });

const ALL_GREEN = { build: "success", compare: "success", sign: "success", deploy: "success" };

/** The outside check as it runs at GitHub, on a fresh clone with its tags, against the server as it is now. */
async function outsideCheck() {
  const clone = mkdtempSync(path.join(dir, "outside-"));
  git(dir, "clone", "--quiet", remote, clone);
  const served = await gatherServed({ origin: serverUrl, fetchImpl: fetch });
  const trusted = await trustedBuilds(readTags(clone), owner.publicKeyBase64, log.publicKeyBase64);
  const result = await assess({ served, trusted, key: owner.publicKeyBase64, rekorKey: log.publicKeyBase64, commitOnMain: () => ({ ok: true }) });
  return [result.verdict, ...result.findings.map((finding: { code: string }) => finding.code)];
}

/** The signature and the log entry were on the repository, and both check, when the server was asked. */
async function expectSignedBeforeDeploy(commit: string) {
  const { tags, signed } = server.atDeploy!;
  const sequence = sequenceOf(commit);
  expect(Object.keys(tags)).toContain(`signed-${sequence}`);
  expect(Object.keys(tags)).not.toContain(`build-${sequence}`);
  expect(JSON.parse(signed["build-manifest.json"])).toMatchObject({ commit, sequence });
  expect(verifyManifest(signed["build-manifest.json"], signed["build-manifest.sig"], owner.publicKeyBase64)).toBe(true);
  expect(await verifyBuildLog(signed["build-log.json"], { manifest: signed["build-manifest.json"], key: owner.publicKeyBase64 }, log.publicKeyBase64)).toBe("valid");
}

describe("a release", () => {
  it("works with today's deploy script: signed, logged and tagged first, then deployed, handed the signature, and tagged as served", { timeout: 60_000 }, async () => {
    const commit = push("one");
    const result = await release(commit);
    expect(result.jobs, result.output).toEqual(ALL_GREEN);
    await expectSignedBeforeDeploy(commit);
    expect(server.events).toEqual(["deploy", "migrate", "log", "sign"]);
    const tags = tagsOf(remote, env);
    expect(tags[`build-${sequenceOf(commit)}`]).toBe(tags[`signed-${sequenceOf(commit)}`]);
    expect(await outsideCheck()).toEqual(["good"]);
  });

  it("works with the deploy script that verifies the tag itself, and the outside check stays good on both sides of the swap", { timeout: 60_000 }, async () => {
    server.script = "new";
    const first = push("one");
    expect((await release(first)).jobs).toEqual(ALL_GREEN);
    const second = push("two");
    const during: unknown[] = [];
    // The next build is signed and tagged and the old one is still served: not a rollback to the outside check
    server.beforeSwap = async () => void during.push(Object.keys(tagsOf(remote, env)).filter((name) => name.endsWith(String(sequenceOf(second)))), await outsideCheck());
    server.events = [];
    const result = await release(second);
    expect(result.jobs, result.output).toEqual(ALL_GREEN);
    await expectSignedBeforeDeploy(second);
    expect(during).toEqual([[`signed-${sequenceOf(second)}`], ["good"]]);
    // The server had the signature when it swapped; the hand-over after it changes nothing
    expect(server.events).toEqual(["deploy", "verified the signed tag", "migrate", "published", "log", "sign"]);
    expect(await outsideCheck()).toEqual(["good"]);
  });

  it("stops at two builds that differ: nothing is signed, logged or tagged, and the server is asked for nothing", { timeout: 60_000 }, async () => {
    env.FAKE_DIFFERS = "b";
    const commit = push("one");
    const logged = log.leaves.length;
    const result = await release(commit);
    expect(result.jobs, result.output).toEqual({ build: "success", compare: "failure", sign: "skipped", deploy: "skipped" });
    expect(log.leaves.length).toBe(logged);
    expect(tagsOf(remote, env)).toEqual({});
    expect(server.events).toEqual([]);
  });

  it("stops when the build cannot be put in the log: no tag and nothing asked of the server", { timeout: 60_000 }, async () => {
    env.FAKE_REKOR = "http://127.0.0.1:1";
    const result = await release(push("one"));
    expect(result.jobs, result.output).toEqual({ build: "success", compare: "success", sign: "failure", deploy: "skipped" });
    expect(tagsOf(remote, env)).toEqual({});
    expect(server.events).toEqual([]);
  });

  it("is refused by the server, before it migrates, when the image it built is not the signed build", { timeout: 60_000 }, async () => {
    server.script = "new";
    const first = push("one");
    expect((await release(first)).jobs).toEqual(ALL_GREEN);
    const before = { ...server.published };
    const second = push("two");
    server.imageDiffers = " from another lockfile";
    server.events = [];
    const result = await release(second);
    expect(result.jobs.deploy, result.output).toBe("failure");
    expect(result.output).toContain("the image differs from the signed manifest");
    expect(server.events).toEqual(["deploy", "verified the signed tag"]);
    expect(server.published).toEqual(before);
    expect(Object.keys(tagsOf(remote, env))).not.toContain(`build-${sequenceOf(second)}`);
    expect(await outsideCheck()).toEqual(["good"]);
  });

  it("gets no signature onto the server and no build tag when today's script serves another build than the signed one", { timeout: 60_000 }, async () => {
    server.imageDiffers = " from another lockfile";
    const commit = push("one");
    const result = await release(commit);
    expect(result.jobs.deploy, result.output).toBe("failure");
    expect(server.published.signature).toBeUndefined();
    expect(Object.keys(tagsOf(remote, env))).toEqual([`signed-${sequenceOf(commit)}`]);
    expect(result.output).toContain("::error::This release did not finish");
  });

  it("can be run again, and signed again by hand, on a commit that is tagged already, without moving a tag", { timeout: 60_000 }, async () => {
    const commit = push("one");
    expect((await release(commit)).jobs).toEqual(ALL_GREEN);
    const tags = tagsOf(remote, env);
    const again = await release(commit);
    expect(again.jobs, again.output).toEqual(ALL_GREEN);
    expect(again.output).toContain("already holds this signed build: kept");
    // What a server that was put back has lost: the signature of the build it serves
    server.published = { manifest: server.published.manifest };
    const hand = await signByHand();
    expect(hand.jobs, hand.output).toEqual({ rebuild: "success", sign: "success" });
    expect(server.published.signature).toBeDefined();
    expect(server.published.log).toBeDefined();
    expect(tagsOf(remote, env)).toEqual(tags);
    expect(hand.output).not.toContain("::warning::");
  });

  it("finishes by hand a release that stopped after the server was asked, and tags it as served", { timeout: 60_000 }, async () => {
    const commit = push("one");
    expect((await release(commit)).jobs).toEqual(ALL_GREEN);
    const second = push("two");
    const swapAlone = server.command.bind(server);
    // The connection for the signature is lost after the server has swapped
    server.command = async (command, input) => (command === "log" ? "connection lost" : swapAlone(command, input));
    expect((await release(second)).jobs.deploy).toBe("failure");
    expect(Object.keys(tagsOf(remote, env))).not.toContain(`build-${sequenceOf(second)}`);
    server.command = swapAlone;
    const hand = await signByHand();
    expect(hand.jobs, hand.output).toEqual({ rebuild: "success", sign: "success" });
    expect(Object.keys(tagsOf(remote, env))).toContain(`build-${sequenceOf(second)}`);
    expect(await outsideCheck()).toEqual(["good"]);
  });

  it("never takes the server back: an older commit released after a newer one is served is stopped before the server is asked", { timeout: 60_000 }, async () => {
    const older = push("one");
    const newer = push("two");
    expect((await release(newer)).jobs).toEqual(ALL_GREEN);
    server.events = [];
    const result = await release(older);
    expect(result.jobs, result.output).toEqual({ ...ALL_GREEN, deploy: "failure" });
    expect(result.output).toContain("Browsers refuse to go back");
    expect(server.events).toEqual([]);
  });

  it("stops when the signed tag of its sequence holds another build, and leaves that tag where it is", { timeout: 60_000 }, async () => {
    const commit = push("one");
    const other = canonicalManifest({ commit: "f".repeat(40), sequence: sequenceOf(commit), files: {} });
    mkdirSync(path.join(work, "build"));
    writeFileSync(path.join(work, "build/build-manifest.json"), other);
    writeFileSync(path.join(work, "build/build-manifest.sig"), signManifest(other, owner.privateKeyPem));
    writeFileSync(path.join(work, "build/build-key"), owner.publicKeyBase64);
    writeFileSync(path.join(work, "build/build-log.json"), JSON.stringify(log.recordManifest(other, owner.privateKeyPem, owner.publicKeyBase64)));
    git(work, "checkout", "--quiet", "--detach");
    git(work, "add", "-f", "build");
    git(work, "commit", "--quiet", "-m", "another build");
    git(work, "push", "--quiet", "origin", `HEAD:refs/tags/signed-${sequenceOf(commit)}`);
    const tags = tagsOf(remote, env);
    const result = await release(commit);
    expect(result.jobs, result.output).toEqual({ build: "success", compare: "success", sign: "failure", deploy: "skipped" });
    expect(result.output).toContain("holds another manifest");
    expect(tagsOf(remote, env)).toEqual(tags);
    expect(server.events).toEqual([]);
  });
});
