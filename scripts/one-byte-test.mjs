#!/usr/bin/env node
// The proof of the outside check and the server's own stop: one byte of a served file is changed in a local copy of a production
// build, and the server's stop and the outside check's alarm are shown, with the times they took. It never touches production: the
// copy is built here, signed with a key made for the test, recorded in a transparency log in memory (whose key the copy's worker and
// the server are given in place of Sigstore's), served on this machine, and the phone is a listener on this machine.
//
//   node scripts/one-byte-test.mjs build     the production build, the copy, the key, the log, the signed manifest (heavy: run it
//                                            with `work-run -M 3G -H 3G -S 256M --`)
//   node scripts/one-byte-test.mjs serve     serves the copy on the chat host and the main host, and the stand-in phone; stays up
//   node scripts/one-byte-test.mjs a         before: the check says GOOD and the chat is served
//   node scripts/one-byte-test.mjs b         one byte changed, the server's stop switched off: the check's alarm, with its time
//   node scripts/one-byte-test.mjs c         the stop switched on: the time until the server stops the chat, and the check again
//   node scripts/one-byte-test.mjs d         the byte put back: the time until the chat is served again, and the check's all-clear
//   node scripts/one-byte-test.mjs stop      stops what `serve` started
// ONE_BYTE_DIR (default /tmp/thecord-one-byte) holds everything; ONE_BYTE_PORT (default 3471) is the port.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync, unlinkSync, openSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalManifest, collectFiles, generateKeyPair, nextIntegrityManifest, signManifest } from "./lib/manifest.mjs";
import { TestRekorLog } from "./lib/rekor-test-log.mjs";
import { REKOR_PUBLIC_KEY } from "./lib/rekor.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.resolve(process.env.ONE_BYTE_DIR || "/tmp/thecord-one-byte");
const PORT = Number(process.env.ONE_BYTE_PORT || 3471);
const DIST = ".next-onebyte";
const CHAT_HOST = `chat.localhost:${PORT}`;
// A name of its own for the main origin: the machine resolves *.localhost to itself, and a redirect to a host the server does not take for its own stays absolute
// (a stand-in on the third port serves public/ of the copy, as the real main origin serves the site's own icons and pictures; a local copy has no sign-in provider to answer for the real one's pages)
const MAIN_HOST = `main.localhost:${PORT + 2}`;
const file = (...parts) => path.join(work, ...parts);
const config = () => JSON.parse(readFileSync(file("config.json"), "utf8"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = () => new Date().toISOString().slice(11, 23);
const say = (line) => {
  console.log(`${stamp()}  ${line}`);
  appendFileSync(file("times.log"), `${stamp()}  ${line}\n`);
};

/** A GET that says its Host: the server tells the two origins apart by it, and the machine resolves both names to itself. */
function get(url, { headers = {} } = {}) {
  return fetch(url, { headers, redirect: "manual", cache: "no-store" }).then(async (response) => ({ status: response.status, headers: response.headers, text: await response.text() }));
}

async function build() {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const sequence = Number(execFileSync("git", ["show", "-s", "--format=%ct", "HEAD"], { cwd: root, encoding: "utf8" }).trim());
  const env = {
    ...process.env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    THECORD_BUILD_TEST_DIR: DIST,
    SOURCE_COMMIT: commit,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_live_${Buffer.from("clerk.example.test$").toString("base64")}`,
    CLERK_SECRET_KEY: "sk_live_not_a_key",
    DATABASE_URL: "postgresql://build:build@localhost:5432/build",
    DIRECT_URL: "postgresql://build:build@localhost:5432/build",
    CALLER_HASH_KEY: "one-byte-test-caller-hash-key-0123456789",
  };
  delete env.AUTH_MODE;
  delete env.NEXT_PUBLIC_AUTH_MODE;
  rmSync(path.join(root, DIST), { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(root, "scripts/build-chat-client.mjs")], { cwd: root, env, stdio: "inherit" });
  execFileSync(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "build"], { cwd: root, env, stdio: "inherit", maxBuffer: 64 * 1024 * 1024 });

  // The copy: what the image holds (the standalone server, public/ and the static files), in a folder of its own
  const copy = file("copy");
  cpSync(path.join(root, DIST, "standalone"), copy, { recursive: true, verbatimSymlinks: true });
  cpSync(path.join(root, "public"), path.join(copy, "public"), { recursive: true });
  cpSync(path.join(root, DIST, "static"), path.join(copy, DIST, "static"), { recursive: true });
  rmSync(path.join(root, DIST), { recursive: true, force: true });

  // The test's own keys: the owner's, and the log's, which the copy's worker is given in place of Sigstore's
  const owner = generateKeyPair();
  const log = new TestRekorLog();
  const worker = path.join(copy, "public/chat-sw.js");
  const source = readFileSync(worker, "utf8");
  if (!source.includes(REKOR_PUBLIC_KEY)) throw new Error("the worker holds no Rekor key to replace");
  writeFileSync(worker, source.replace(REKOR_PUBLIC_KEY, log.publicKeyBase64));

  const files = collectFiles({ distDir: path.join(copy, DIST), publicDir: path.join(copy, "public") });
  const manifest = canonicalManifest({ commit, sequence, files });
  mkdirSync(path.join(copy, "build-manifest"), { recursive: true });
  writeFileSync(path.join(copy, "build-manifest/build-manifest.json"), manifest);
  const sri = nextIntegrityManifest(files);
  mkdirSync(path.join(copy, DIST, "server"), { recursive: true });
  writeFileSync(path.join(copy, DIST, "server/subresource-integrity-manifest.json"), sri);

  const signature = signManifest(manifest, owner.privateKeyPem);
  const entry = JSON.stringify(log.recordManifest(manifest, owner.privateKeyPem, owner.publicKeyBase64));
  const published = file("published");
  mkdirSync(published, { recursive: true });
  writeFileSync(path.join(published, "build-manifest.json"), manifest);
  writeFileSync(path.join(published, "build-manifest.sig"), signature + "\n");
  writeFileSync(path.join(published, "build-key"), owner.publicKeyBase64 + "\n");
  writeFileSync(path.join(published, "build-log.json"), entry);

  // The repository the check reads its signed builds from: one commit on main and the tag of the signed build
  const repo = file("repo");
  mkdirSync(path.join(repo, "build"), { recursive: true });
  for (const [from, to] of [["build-manifest.json", "build-manifest.json"], ["build-manifest.sig", "build-manifest.sig"], ["build-key", "build-key"], ["build-log.json", "build-log.json"]]) cpSync(path.join(published, from), path.join(repo, "build", to));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.test", ...args], { cwd: repo, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "signed build");
  git("tag", `build-${sequence}`);
  writeFileSync(file("config.json"), JSON.stringify({ commit, sequence, ownerKey: owner.publicKeyBase64, rekorKey: log.publicKeyBase64, files: Object.keys(files).length }, null, 2));
  console.log(`built: ${Object.keys(files).length} files, commit ${commit.slice(0, 12)}, sequence ${sequence}; copy in ${copy}`);
}

function serve() {
  const c = config();
  const topic = "one-byte-test-stand-in-topic-0123456789";
  const origins = `http://${MAIN_HOST},http://${CHAT_HOST}`;
  const out = openSync(file("server.log"), "a");
  const server = spawn(process.execPath, ["server.js"], {
    cwd: file("copy"),
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      PORT: String(PORT),
      HOSTNAME: "::1",
      THECORD_BUILD_TEST_DIR: DIST,
      E2EE_ENABLED: "true",
      CHAT_ORIGIN: `http://${CHAT_HOST}`,
      MAIN_ORIGIN: `http://${MAIN_HOST}`,
      AUTH_ALLOWED_ORIGINS: origins,
      BUILD_MANIFEST_DIR: file("published"),
      BUILD_MANIFEST_PUBLIC_KEY: c.ownerKey,
      BUILD_LOG_KEY: c.rekorKey,
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_live_${Buffer.from("clerk.example.test$").toString("base64")}`,
      CLERK_SECRET_KEY: "sk_live_not_a_key",
      DATABASE_URL: "postgresql://build:build@localhost:5432/build",
      DIRECT_URL: "postgresql://build:build@localhost:5432/build",
      CALLER_HASH_KEY: "one-byte-test-caller-hash-key-0123456789",
      TWO_FACTOR_KEY: "one-byte-test-two-factor-key-0123456789ab",
    },
    stdio: ["ignore", out, out],
  });
  writeFileSync(file("server.pid"), String(server.pid));
  // The stand-in for the phone: every push the notifier sends lands here, with its time
  const phone = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      appendFileSync(file("phone.log"), JSON.stringify({ at: Date.now(), topic: request.url.slice(1), title: request.headers.title, priority: request.headers.priority, body: Buffer.concat(chunks).toString() }) + "\n");
      response.end("{}");
    });
  });
  phone.listen(PORT + 1, "127.0.0.1");
  const site = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, "http://x").pathname).replace(/^\/+/, "");
    const target = path.join(file("copy/public"), name);
    if (!target.startsWith(file("copy/public") + path.sep) || !existsSync(target) || statSync(target).isDirectory()) {
      // The way into the chat goes through the main origin's sign-in, which a local copy does not have
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.statusCode = name.startsWith("chat-") ? 200 : 404;
      return response.end("<!doctype html><title>Main origin stand-in</title><body style=\"font:16px system-ui;padding:2rem\"><p>This is the stand-in for the main origin of the local copy. The sign-in lives there on the real site, and a local copy has none.</p>");
    }
    response.end(readFileSync(target));
  });
  site.listen(PORT + 2, "::1");
  writeFileSync(file("phone.json"), JSON.stringify({ topic, url: `http://127.0.0.1:${PORT + 1}` }));
  writeFileSync(file("phone.pid"), String(process.pid));
  server.on("exit", (code) => {
    console.log(`the server exited: ${code}`);
    phone.close();
    process.exit(0);
  });
  console.log(`serving on http://${MAIN_HOST} and http://${CHAT_HOST}; the stand-in phone on ${PORT + 1}`);
}

async function ready() {
  for (let i = 0; i < 100; i++) {
    const answer = await get(`http://${CHAT_HOST}/chat-sw.js`).catch(() => null);
    if (answer && answer.status === 200) return;
    await sleep(300);
  }
  throw new Error("the copy did not come up");
}

const phoneMessages = () => (existsSync(file("phone.log")) ? readFileSync(file("phone.log"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);

/** The outside check as the workflow runs it, against the copy: its verdict, how long it took, and what it sent to the phone. */
async function watcher(label) {
  const c = config();
  const t0 = Date.now();
  const result = file(`result-${label}.json`);
  const run = await new Promise((resolve) => {
    let output = "";
    const child = spawn(process.execPath, [path.join(root, "scripts/outside-check.mjs"), "--origin", `http://${CHAT_HOST}`, "--main-origin", `http://${MAIN_HOST}`, "--key", c.ownerKey, "--rekor-key", c.rekorKey, "--no-github", "--branch", "main", "--state", file("state.json"), "--out", result], { cwd: file("repo") });
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("close", (code) => resolve({ code, output }));
  });
  const phone = JSON.parse(readFileSync(file("phone.json"), "utf8"));
  const before = phoneMessages().length;
  const notified = await new Promise((resolve) => {
    let output = "";
    const child = spawn(process.execPath, [path.join(root, "scripts/outside-notify.mjs"), result], { env: { PATH: process.env.PATH, OUTSIDE_NTFY_TOPIC: phone.topic, NTFY_URL: phone.url } });
    child.stdout.on("data", (d) => (output += d));
    child.on("close", () => resolve(output.trim()));
  });
  const sent = phoneMessages().slice(before);
  return { ...run, ms: Date.now() - t0, result: JSON.parse(readFileSync(result, "utf8")), notified, sent, startedAt: t0 };
}

function chunkFile() {
  const dir = path.join(file("copy"), DIST, "static/chunks");
  const name = readdirSync(dir).filter((n) => n.endsWith(".js")).sort().find((n) => statSync(path.join(dir, n)).size > 2000);
  return path.join(dir, name);
}

const stopOff = () => file("published/stop-off");

async function phaseA() {
  await ready();
  const t0 = Date.now();
  const w = await watcher("a");
  say(`A  before: the outside check says ${w.result.verdict.toUpperCase()} (${w.ms} ms); signature ${w.result.signature}; commit ${String(w.result.commit).slice(0, 12)}`);
  const page = await get(`http://${CHAT_HOST}/servers`);
  say(`A  the chat page: status ${page.status}, ${page.text.length} bytes, stopped header: ${page.headers.get("x-chat-stopped")}`);
  const manifest = await get(`http://${CHAT_HOST}/.well-known/thecord/build-manifest.json`);
  say(`A  the published manifest: status ${manifest.status}`);
  say(`A  phone messages so far: ${phoneMessages().length}; total ${Date.now() - t0} ms`);
}

async function phaseB() {
  writeFileSync(stopOff(), "");
  const target = chunkFile();
  const bytes = readFileSync(target);
  const at = 100;
  writeFileSync(file("flip.json"), JSON.stringify({ target, at, original: bytes[at] }));
  const changed = Buffer.from(bytes);
  changed[at] = bytes[at] ^ 0x01;
  const t0 = Date.now();
  writeFileSync(target, changed);
  say(`B  one byte changed: ${path.relative(file("copy"), target)} offset ${at}, ${bytes[at]} -> ${changed[at]} (the server's stop is switched off for this step)`);
  const w = await watcher("b");
  say(`B  the outside check says ${w.result.verdict.toUpperCase()}${w.result.confirmed ? " (confirmed on the second look)" : ""}: ${w.result.findings.map((f) => `${f.code}: ${f.message}`).join(" | ")}`);
  say(`B  change to verdict ${w.ms} ms; the push to the phone: ${w.notified.replace(/\n/g, "; ")}; ${w.sent.map((m) => `"${m.title}" priority ${m.priority} at +${m.at - t0} ms`).join(", ")}`);
  const page = await get(`http://${CHAT_HOST}/servers`);
  say(`B  while the stop is off the chat is still served: status ${page.status}`);
}

async function phaseC() {
  const t0 = Date.now();
  unlinkSync(stopOff());
  say("C  the server's stop switched on; waiting for its next look (every 60 s)");
  let stopped = null;
  for (let i = 0; i < 150 && !stopped; i++) {
    const page = await get(`http://${CHAT_HOST}/servers`);
    if (page.status === 503) stopped = page;
    else await sleep(1000);
  }
  if (!stopped) throw new Error("the server did not stop");
  say(`C  the server stopped the chat ${Date.now() - t0} ms after the switch: status 503, reason "${stopped.headers.get("x-chat-stopped")}", ${stopped.text.includes("Chatten är pausad") && stopped.text.includes("The chat is paused") ? "the page says it in Swedish and English" : "PAGE TEXT MISSING"}`);
  const script = await get(`http://${CHAT_HOST}/_next/static/chunks/${path.basename(chunkFile())}`);
  const manifest = await get(`http://${CHAT_HOST}/.well-known/thecord/build-manifest.json`);
  say(`C  a script of the chat: ${script.status}; the published manifest: ${manifest.status}`);
  const w = await watcher("c");
  say(`C  the outside check says ${w.result.verdict.toUpperCase()}: ${w.result.findings.map((f) => f.code).join(", ")}; new pushes to the phone: ${w.sent.length} (the incident was open already)`);
}

async function phaseD() {
  const { target, at, original } = JSON.parse(readFileSync(file("flip.json"), "utf8"));
  const bytes = readFileSync(target);
  bytes[at] = original;
  const t0 = Date.now();
  writeFileSync(target, bytes);
  say(`D  the byte put back (${path.relative(file("copy"), target)} offset ${at}); waiting for the server's next look`);
  let back = null;
  for (let i = 0; i < 150 && !back; i++) {
    const page = await get(`http://${CHAT_HOST}/servers`);
    if (page.status === 200) back = page;
    else await sleep(1000);
  }
  if (!back) throw new Error("the server did not come back");
  say(`D  the chat is served again ${Date.now() - t0} ms after the byte was put back: status 200`);
  const w = await watcher("d");
  say(`D  the outside check says ${w.result.verdict.toUpperCase()} (${w.ms} ms); the push to the phone: ${w.sent.map((m) => `"${m.title}" priority ${m.priority} at +${m.at - t0} ms`).join(", ") || "none"}`);
}

function stop() {
  for (const name of ["server.pid", "phone.pid"]) {
    if (!existsSync(file(name))) continue;
    const pid = Number(readFileSync(file(name), "utf8"));
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
    unlinkSync(file(name));
  }
  console.log("stopped");
}

const command = process.argv[2];
const phases = { a: phaseA, b: phaseB, c: phaseC, d: phaseD };
if (command === "build") await build();
else if (command === "serve") serve();
else if (phases[command]) await phases[command]();
else if (command === "stop") stop();
else {
  console.error("say build, serve, a, b, c, d or stop");
  process.exit(2);
}
