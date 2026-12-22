#!/usr/bin/env node
// A preview of the log rule, run on this machine: the chat worker (public/chat-sw.js, the file the browsers get) is pointed at a
// local origin that publishes a signed build, and says what it does with it:
//   node scripts/preview-build-log.mjs
// Each case prints the worker's verdict and exits 1 when one is not the expected one. The log is one in memory with a key of its own,
// handed to the worker in place of Sigstore's, so nothing is written to the public log. What it shows is the rule, not the log.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TestRekorLog } from "./lib/rekor-test-log.mjs";

const worker = createRequire(import.meta.url)(path.join(path.dirname(fileURLToPath(import.meta.url)), "../public/chat-sw.js"));
const integrity = (text) => "sha384-" + createHash("sha384").update(text).digest("base64");
const owner = generateKeyPairSync("ed25519");
const ownerPublic = owner.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const log = new TestRekorLog();

const SHELL = "<!doctype html><html><body><div id=root></div></body></html>";
const build = (sequence, script) => {
  const files = { "_next/static/app.js": script, "chat-shell.html": SHELL, "chat-sw.js": "the worker" };
  const manifest = JSON.stringify({ app: "thecord", commit: "a".repeat(40), files: Object.fromEntries(Object.entries(files).map(([name, body]) => [name, integrity(body)])), sequence, version: 1 }, null, 2) + "\n";
  return { files, manifest, signature: sign(null, Buffer.from(manifest), owner.privateKey).toString("base64") };
};

/** What the origin publishes now: the signed build and its log entry (or none), plus the files themselves. */
const published = { build: build(10, "console.log('v1')"), entry: null };
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const well = "/.well-known/thecord/";
  const body = {
    [well + "build-manifest.json"]: published.build.manifest,
    [well + "build-manifest.sig"]: published.build.signature,
    [well + "build-key"]: ownerPublic,
    [well + "build-log.json"]: published.entry,
    "/_next/static/app.js": published.build.files["_next/static/app.js"],
    "/chat-sw.js": published.build.files["chat-sw.js"],
  }[url.pathname];
  if (body === undefined || body === null) {
    if (url.pathname === "/servers/1") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      return res.end(SHELL);
    }
    res.statusCode = 404;
    return res.end("");
  }
  res.end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

class Cache {
  entries = new Map();
  async match(key) {
    return this.entries.get(new URL(key, origin).pathname)?.clone();
  }
  async put(key, response) {
    this.entries.set(new URL(key, origin).pathname, response);
  }
  async delete(key) {
    return this.entries.delete(new URL(key, origin).pathname);
  }
  async keys() {
    return [...this.entries.keys()];
  }
}

function freshWorker() {
  const stores = new Map();
  return worker.createBuildGuard({ caches: { open: async (name) => stores.get(name) ?? stores.set(name, new Cache()).get(name) }, fetch: (request) => fetch(request), crypto: globalThis.crypto, origin, rekorKey: log.publicKeyBase64 });
}
const logged = (b) => JSON.stringify(log.recordManifest(b.manifest, owner.privateKey, ownerPublic));
const navigate = (pathname) => Object.defineProperty(new Request(origin + pathname), "mode", { value: "navigate" });

let failed = 0;
function report(name, got, want) {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${got}${ok ? "" : ` (expected ${want})`}`);
}

// A visitor's first sight of a build
published.entry = logged(published.build);
let guard = freshWorker();
report("signed, and in the public log      -> the worker", await guard.evaluate(), "pinned");
report("   the page it is served             ", String((await guard.onFetch(navigate("/servers/1"))).status), "200");

published.entry = null;
guard = freshWorker();
report("signed, and not in the log         -> the worker", await guard.evaluate(), "refused");
report("   the page it is served             ", String((await guard.onFetch(navigate("/servers/1"))).status), "503");
report("   its script                        ", String((await guard.onFetch(new Request(`${origin}/_next/static/app.js`))).status), "503");

published.entry = logged(build(10, "something else"));
guard = freshWorker();
report("signed, a log entry of another build -> the worker", await guard.evaluate(), "refused");

// A visitor who has the first build pinned, and a newer one is published
published.build = build(10, "console.log('v1')");
published.entry = logged(published.build);
guard = freshWorker();
await guard.evaluate();
published.build = build(11, "console.log('v2')");
published.entry = null;
report("newer, signed, and not in the log  -> the worker", await guard.evaluate(), "refused");
report("   the unlogged build's script       ", String((await guard.onFetch(new Request(`${origin}/_next/static/app.js`))).status), "503");
published.entry = logged(published.build);
report("newer, signed, and in the log       -> the worker", await guard.evaluate(), "update");

server.close();
console.log(failed ? `${failed} case(s) went the wrong way` : "every case went the way the rule says");
process.exit(failed ? 1 : 0);
