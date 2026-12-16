#!/usr/bin/env node
// Two headless browsers exchange end-to-end encrypted messages through the mock service (the contract of /api/e2ee), on the
// production build of the package: OpenMLS in a worker, the state sealed in IndexedDB, one writer at a time by Web Locks.
// It also measures the size of what a page loads when the package is switched on, and checks the switch off.
//
//   node e2e/e2ee-browsers.mjs
//
// Needs, outside the repository's dependencies (nothing here is installed by the project):
//   PLAYWRIGHT_CORE   path to a playwright-core install (the folder that holds node_modules/playwright-core), or have it resolvable
//   CHROME_PATH       a Chrome or Chromium (a chrome-headless-shell works)
// Optional: E2EE_SIZES_OUT=<file> writes the measured sizes as JSON.
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { build, createServer as createViteServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(process.env.PLAYWRIGHT_CORE ? join(process.env.PLAYWRIGHT_CORE, "noop.js") : import.meta.url);
const { chromium } = require("playwright-core");
const executablePath = process.env.CHROME_PATH;
if (!executablePath || !existsSync(executablePath)) {
  console.error("Set CHROME_PATH to a Chrome or Chromium binary.");
  process.exit(2);
}

// ---- build, and measure ----

const outDir = mkdtempSync(join(tmpdir(), "e2ee-page-"));
// The app's own imports use the "@/" alias of tsconfig (src/); the harness has no app config, so it names the alias itself
const alias = [{ find: /^@\//, replacement: `${join(root, "src")}/` }];

await build({
  root: join(root, "e2e/e2ee"),
  configFile: false,
  resolve: { alias },
  base: "./",
  logLevel: "warn",
  build: { outDir, emptyOutDir: true, target: "es2022", assetsInlineLimit: 0 },
  worker: { format: "es" },
});

function listFiles(dir, base = dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full, base) : [full.slice(base.length + 1)];
  });
}

const sizes = {};
for (const file of listFiles(outDir)) {
  const bytes = readFileSync(join(outDir, file));
  sizes[file] = { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length, brotli: brotliCompressSync(bytes).length };
}
const total = Object.values(sizes).reduce((t, s) => ({ raw: t.raw + s.raw, gzip: t.gzip + s.gzip, brotli: t.brotli + s.brotli }), { raw: 0, gzip: 0, brotli: 0 });
console.log("bundle (what the package loads, built with vite, minified):");
for (const [file, s] of Object.entries(sizes)) console.log(`  ${file.padEnd(40)} raw ${String(s.raw).padStart(9)}  gzip ${String(s.gzip).padStart(8)}  brotli ${String(s.brotli).padStart(8)}`);
console.log(`  ${"total".padEnd(40)} raw ${String(total.raw).padStart(9)}  gzip ${String(total.gzip).padStart(8)}  brotli ${String(total.brotli).padStart(8)}`);
if (process.env.E2EE_SIZES_OUT) writeFileSync(process.env.E2EE_SIZES_OUT, JSON.stringify({ files: sizes, total }, null, 2));

// ---- the server: the built page, and the mock service on /api/e2ee ----

const vite = await createViteServer({ root, configFile: false, resolve: { alias }, appType: "custom", logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
const { MockE2eeService } = await vite.ssrLoadModule("/src/lib/e2ee/mock-service.ts");
const service = new MockE2eeService();
service.addMember("s1", "alice", "OWNER");
service.addMember("s1", "bob");

const MIME = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css" };
const server = createHttpServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/e2ee")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const response = await service.handle(new Request(`http://localhost${req.url}`, { method: req.method, headers, body: req.method === "GET" ? undefined : body }));
      res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json", "cache-control": "no-store" });
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const full = join(outDir, file);
    if (!full.startsWith(outDir) || !existsSync(full)) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(full)] ?? "application/octet-stream" }).end(readFileSync(full));
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://localhost:${server.address().port}`;

// ---- the checks ----

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : detail ? `: ${detail}` : ""}`);
  if (!ok) failures += 1;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const launch = () => chromium.launch({ executablePath, args: ["--no-sandbox"] });
const person = async (browser, user) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: "mock-user", value: user, url: origin }]);
  return context;
};
const open = async (context) => {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("  page error:", e.message));
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => window.e2ee);
  return page;
};

const browserA = await launch();
const browserB = await launch();
try {
  const contextA = await person(browserA, "alice");
  const contextB = await person(browserB, "bob");
  const alice = await open(contextA);
  const bob = await open(contextB);

  // The switch off: a page told `enabled: false` makes no worker, opens no database and asks the server nothing.
  const off = await alice.evaluate(async () => {
    try {
      await window.e2ee.open("alice", false);
      return { threw: false };
    } catch (e) {
      return { threw: true, name: e.name, workers: window.workersMade, databases: await window.e2ee.databases() };
    }
  });
  check("switch off: the entry point refuses", off.threw && off.name === "E2eeDisabledError", JSON.stringify(off));
  check("switch off: no worker started", off.workers === 0, JSON.stringify(off));
  check("switch off: no database opened", !off.databases.includes("thecord-e2ee"), JSON.stringify(off));
  check("switch off: no request reached the server", service.log.length === 0, `${service.log.length} requests`);

  // The switch on: two browsers, two people.
  // Each person's first device makes the identity and registers: open, then set up
  await alice.evaluate(() => window.e2ee.open("alice"));
  await bob.evaluate(() => window.e2ee.open("bob"));
  const aliceDevice = await alice.evaluate(() => window.e2ee.setUp());
  const bobDevice = await bob.evaluate(() => window.e2ee.setUp());
  check("both devices start in a worker (OpenMLS in wasm)", /^[0-9a-f-]{36}$/.test(aliceDevice) && /^[0-9a-f-]{36}$/.test(bobDevice) && (await alice.evaluate(() => window.workersMade)) === 1);

  const { groupId } = await alice.evaluate(() => window.e2ee.createGroup("s1"));
  const added = await alice.evaluate((g) => window.e2ee.addDevices(g, "bob"), groupId);
  check("alice adds bob's device with a commit and a welcome", same(added.added, [bobDevice]) && added.epoch === 1, JSON.stringify(added));
  const joined = await bob.evaluate(() => window.e2ee.joinWelcomes());
  check("bob joins from the welcome", joined.length === 1 && joined[0].groupId === groupId && joined[0].epoch === 1, JSON.stringify(joined));

  await alice.evaluate((g) => window.e2ee.send(g, "hello from alice, the needle 4f9a"), groupId);
  check("bob receives alice's message", same(await bob.evaluate((g) => window.e2ee.receive(g), groupId), ["hello from alice, the needle 4f9a"]));
  await bob.evaluate((g) => window.e2ee.send(g, "and hello back from bob"), groupId);
  check("alice receives bob's message", same(await alice.evaluate((g) => window.e2ee.receive(g), groupId), ["and hello back from bob"]));

  await alice.evaluate((g) => window.e2ee.commit(g), groupId);
  await alice.evaluate((g) => window.e2ee.send(g, "after a commit"), groupId);
  check("a commit by alice moves both to epoch 2 and the conversation goes on", same(await bob.evaluate((g) => window.e2ee.receive(g), groupId), ["after a commit"]) && (await bob.evaluate(() => window.e2ee.groups()))[0].epoch === 2);

  check("the server holds no plaintext", !service.dump().includes("needle 4f9a") && !JSON.stringify(service.log).includes("needle 4f9a"));

  // The state is sealed in IndexedDB.
  const stored = await alice.evaluate((g) => window.e2ee.inspect("alice", ["needle 4f9a", "hello from alice", g]), groupId);
  check("the state is a sealed record with a non-extractable AES key", stored.keyIsCryptoKey && stored.keyExtractable === false && stored.keyAlgorithm === "AES-GCM" && stored.bytes > 1000, JSON.stringify(stored));
  check("the sealed record holds no plaintext", stored.containsNeedle === false);

  // A reload: the page is gone, the state is not.
  await alice.reload();
  await alice.waitForFunction(() => window.e2ee);
  const again = await alice.evaluate(() => window.e2ee.open("alice"));
  check("after a reload the device is the same", again === aliceDevice);
  check("after a reload the group and its epoch are kept", same((await alice.evaluate(() => window.e2ee.groups())).map((g) => [g.groupId, g.epoch]), [[groupId, 2]]));
  await alice.evaluate((g) => window.e2ee.send(g, "sent after a reload"), groupId);
  check("after a reload alice still sends, and bob reads it", same(await bob.evaluate((g) => window.e2ee.receive(g), groupId), ["sent after a reload"]));

  // A second tab of alice's browser, same profile.
  const tab2 = await open(contextA);
  check("a second tab opens the same device", (await tab2.evaluate(() => window.e2ee.open("alice"))) === aliceDevice);
  check("a second tab sees the group", same((await tab2.evaluate(() => window.e2ee.groups())).map((g) => g.groupId), [groupId]));

  // One tab writes at a time: while a tab holds the profile's lock, the other's write waits.
  await alice.evaluate(() => {
    window.release = null;
    window.held = new Promise((resolveHeld) => navigator.locks.request("thecord-e2ee:alice", () => new Promise((release) => { window.release = release; resolveHeld(true); })));
  });
  await alice.evaluate(() => window.held);
  let finished = false;
  const sending = tab2.evaluate((g) => window.e2ee.send(g, "from the second tab"), groupId).then(() => { finished = true; });
  await new Promise((r) => setTimeout(r, 1500));
  check("the second tab's write waits while the first holds the lock", finished === false);
  await alice.evaluate(() => window.release());
  await sending;
  check("it goes through when the lock is let go", finished === true);

  // Both tabs write at once.
  await Promise.all([
    alice.evaluate((g) => window.e2ee.send(g, "tab one, first"), groupId),
    tab2.evaluate((g) => window.e2ee.send(g, "tab two, first"), groupId),
    alice.evaluate((g) => window.e2ee.commit(g), groupId),
    tab2.evaluate((g) => window.e2ee.send(g, "tab two, second"), groupId),
  ]);
  const got = (await bob.evaluate((g) => window.e2ee.receive(g), groupId)).sort();
  check("messages from both tabs written at once all arrive", same(got, ["from the second tab", "tab one, first", "tab two, first", "tab two, second"].sort()), JSON.stringify(got));
  const epochs = [(await alice.evaluate(() => window.e2ee.groups()))[0].epoch, (await tab2.evaluate(() => window.e2ee.groups()))[0].epoch, (await bob.evaluate(() => window.e2ee.groups()))[0].epoch];
  check("both tabs and bob agree on the epoch", epochs[0] === epochs[1] && epochs[1] === epochs[2], JSON.stringify(epochs));

  // Bob's browser is closed and opened again from its stored profile: a new browser process keeps nothing but disk, so this is
  // done with a new page of the same context (the database lives in the context).
  const bob2 = await open(contextB);
  check("bob's second page opens the same device", (await bob2.evaluate(() => window.e2ee.open("bob"))) === bobDevice);
  await alice.evaluate((g) => window.e2ee.send(g, "bob, are you there"), groupId);
  check("and reads what alice sent meanwhile", same(await bob2.evaluate((g) => window.e2ee.receive(g), groupId), ["bob, are you there"]));
} finally {
  await browserA.close();
  await browserB.close();
  server.close();
  await vite.close();
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
