#!/usr/bin/env node
// Two members of a server use TheCord's encrypted channel pages in two real headless Chrome sessions: the page is the workspace the
// channel page mounts (EncryptedServerWorkspace under E2eeProvider, DirectProvider and the rest), built with vite; the device is
// the real one (OpenMLS in a worker, the state sealed in IndexedDB); the server is the real /api/e2ee route handlers on the in-memory
// database the route tests use, with the person's stream (SSE) on the same event bus the routes publish to. Only the session, the
// channel list and the member list are stood in for.
//
//   node e2e/e2ee-channels.mjs        (E2EE_TRACE=1 prints every request and stream event, in order)
//
// Needs, outside the repository's dependencies (nothing here is installed by the project):
//   PLAYWRIGHT_CORE   path to a playwright-core install (the folder that holds node_modules/playwright-core), or have it resolvable
//   CHROME_PATH       a Chrome or Chromium (a chrome-headless-shell works)
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { build, createServer as createViteServer } from "vite";
import react from "@vitejs/plugin-react";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(process.env.PLAYWRIGHT_CORE ? join(process.env.PLAYWRIGHT_CORE, "noop.js") : import.meta.url);
const { chromium } = require("playwright-core");
const executablePath = process.env.CHROME_PATH;
if (!executablePath || !existsSync(executablePath)) {
  console.error("Set CHROME_PATH to a Chrome or Chromium binary.");
  process.exit(2);
}
process.env.E2EE_ENABLED = "true";
process.env.NEXT_PUBLIC_AUTH_MODE = "demo";

const S = "00000000-aaaa-4000-8000-000000000001";
const GENERAL = "11111111-aaaa-4111-8111-111111111111";
const RANDOM = "22222222-aaaa-4222-8222-222222222222";
const PEOPLE = { alice: { id: "u-alice", name: "Anna Svensson" }, bob: { id: "u-bob", name: "Bertil Karlsson" } };

// ---- the page, built ----

const outDir = mkdtempSync(join(tmpdir(), "e2ee-channels-"));
const pageAlias = [
  { find: /^next\/navigation$/, replacement: join(root, "e2e/e2ee-channels/shims/navigation.ts") },
  { find: /^next\/link$/, replacement: join(root, "e2e/e2ee-channels/shims/link.tsx") },
  { find: /^@prisma\/client$/, replacement: join(root, "e2e/e2ee-channels/shims/prisma-client.ts") },
  { find: /^@\//, replacement: `${join(root, "src")}/` },
];
await build({
  root: join(root, "e2e/e2ee-channels"),
  configFile: false,
  plugins: [react()],
  resolve: { alias: pageAlias },
  define: { "process.env.NEXT_PUBLIC_AUTH_MODE": '"demo"' },
  base: "/",
  logLevel: "warn",
  build: { outDir, emptyOutDir: true, target: "es2022", assetsInlineLimit: 0, minify: false },
  worker: { format: "es" },
});

// ---- the server: the real routes, run through vite's module loader with the app's session, database and gate stood in for ----

const shims = join(root, "e2e/e2ee-channels/host-shims.ts");
const vite = await createViteServer({
  root,
  configFile: false,
  resolve: {
    alias: [
      { find: /^next\/headers$/, replacement: shims },
      { find: /^@\/lib\/prisma$/, replacement: shims },
      // lib/rbac.ts takes it from beside itself
      { find: /^\.\/prisma$/, replacement: shims },
      { find: /^@\/lib\/auth$/, replacement: shims },
      { find: /^@\/lib\/second-factor\/gate$/, replacement: shims },
      { find: /^@\//, replacement: `${join(root, "src")}/` },
    ],
  },
  appType: "custom",
  logLevel: "error",
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const host = await vite.ssrLoadModule("/e2e/e2ee-channels/host-shims.ts");
const { createFakeE2eeDb } = await vite.ssrLoadModule("/src/__tests__/fake-e2ee-db.ts");
const { routeFetch } = await vite.ssrLoadModule("/src/__tests__/e2ee-route-fetch.ts");
const { subscribeUser } = await vite.ssrLoadModule("/src/lib/realtime/direct.ts");
const db = createFakeE2eeDb();
host.state.db = db;
db.tables.member.rows.push({ id: "m1", userId: PEOPLE.alice.id, serverId: S, role: "OWNER" }, { id: "m2", userId: PEOPLE.bob.id, serverId: S, role: "GUEST" });
db.tables.channel.rows.push({ id: GENERAL, serverId: S, name: "general", isPrivate: false }, { id: RANDOM, serverId: S, name: "random", isPrivate: false });

const publicUser = (p) => ({ id: p.id, name: p.name, avatarId: null });
const PLAIN = { [GENERAL]: "general", [RANDOM]: "random" };
// The owner's switch, as the host holds it: the sealed names her device sent. The real route runs on the cut-over's own database
// (src/__tests__/legacy-cutover.test.ts); here it is stood in for by the host, which does what the route does to the rows.
let switched = null;
/** The server's channels as the route lists them: plain names before the switch, the row's id and the sealed name after it. */
const channelList = () =>
  [GENERAL, RANDOM].map((id, position) => ({
    id,
    name: switched ? id : PLAIN[id],
    ...(switched ? { nameSealed: switched.channels[id] } : {}),
    position,
    topic: null,
    isPrivate: false,
    kind: "TEXT",
    serverId: S,
    createdAt: "2026-12-14T09:00:00.000Z",
  }));
const requests = [];
const whoOf = (req) => (/(?:^|; )mock-user=bob/.test(req.headers.cookie ?? "") ? "bob" : "alice");
const json = (res, body, status = 200) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));

const MIME = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css" };
const server = createHttpServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const who = whoOf(req);
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
      requests.push({ who, method: req.method, path: url.pathname });
      if (url.pathname.startsWith("/api/e2ee")) {
        const response = await routeFetch(who)(url.pathname + url.search, { method: req.method, ...(body ? { body } : {}) });
        res.writeHead(response.status, { "content-type": "application/json", "cache-control": "no-store" }).end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      if (url.pathname === "/api/me/stream") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write(": open\n\n");
        const stop = subscribeUser(PEOPLE[who].id, (event) => (requests.push({ who, method: "SSE", path: event.type }), res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)));
        req.on("close", stop);
        return;
      }
      if (url.pathname === "/api/e2e/state") return json(res, { serverNameSealed: switched?.server ?? null, channels: channelList() });
      if (url.pathname === `/api/servers/${S}/e2ee/switch` && req.method === "POST") {
        switched = JSON.parse(body).names;
        for (const row of db.tables.channel.rows) Object.assign(row, { name: row.id, nameSealed: Buffer.from(switched.channels[row.id], "base64url") });
        return json(res, { ok: true });
      }
      if (url.pathname === `/api/servers/${S}/channels`) return json(res, { channels: channelList() });
      if (url.pathname === `/api/servers/${S}/members`) return json(res, { members: [{ user: publicUser(PEOPLE.alice), role: "OWNER" }, { user: publicUser(PEOPLE.bob), role: "GUEST" }] });
      if (url.pathname === `/api/servers/${S}/voice`) return json(res, { participants: [] });
      if (/\/channels\/[^/]+\/messages$/.test(url.pathname) && req.method === "GET") return json(res, { messages: [] });
      return json(res, {});
    }
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const full = join(outDir, file);
    const found = full.startsWith(outDir) && existsSync(full) && statSync(full).isFile();
    const target = found ? full : join(outDir, "index.html");
    res.writeHead(200, { "content-type": MIME[extname(target)] ?? "application/octet-stream", "cache-control": "no-store" }).end(readFileSync(target));
  } catch (error) {
    console.log("host error:", error);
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
const SECOND = 1000;
/** Waits for a condition in the page; a miss is a failed check that says what the page showed. */
async function until(page, name, fn, arg, timeout = 60 * SECOND) {
  try {
    await page.waitForFunction(fn, arg, { timeout });
    check(name, true);
    return true;
  } catch {
    const shown = await page.evaluate(() => (document.body.textContent ?? "").slice(0, 400)).catch(() => "(page gone)");
    check(name, false, `the page showed: ${shown}`);
    return false;
  }
}

const browserA = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
const browserB = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
const person = async (browser, user) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: "mock-user", value: user, url: origin }]);
  return context;
};
const open = async (context, path = "/") => {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("  page error:", e.message));
  page.on("console", (message) => message.type() === "error" && console.log("  console:", message.text().slice(0, 300)));
  await page.goto(`${origin}${path}`);
  return page;
};
const send = async (page, text) => {
  await page.waitForSelector("textarea.message-input-field");
  await page.fill("textarea.message-input-field", text);
  await page.click("button.message-send");
};
/** The first device of a person, set up on the identity screen of the chat panel: the recovery key is shown, acknowledged, the device finishes. */
async function setUp(page, name) {
  const shown = await until(page, `${name}: the identity screen shows the recovery key`, () => !!document.querySelector(".e2ee-recovery code"));
  if (!shown) return false;
  await page.click(".e2ee-ack input");
  await page.getByRole("button", { name: "Finish set-up" }).click();
  return true;
}

try {
  const contextA = await person(browserA, "alice");
  const contextB = await person(browserB, "bob");

  // The switch off: the plaintext workspace, no device, no worker, no request to the encryption routes.
  const before = requests.length;
  const off = await open(contextA, "/?switch=off");
  await off.waitForSelector("textarea.message-input-field");
  check("switch off: the page is the plaintext workspace with its composer", true);
  check("switch off: no worker started", (await off.evaluate(() => window.workersMade)) === 0);
  check("switch off: no request reached /api/e2ee", requests.slice(before).every((r) => !r.path.startsWith("/api/e2ee")), JSON.stringify(requests.slice(before).map((r) => r.path)));
  await off.close();

  // The switch on: Alice's first device
  const alice = await open(contextA);
  if (!(await setUp(alice, "alice"))) throw new Error("alice could not set up");
  await until(alice, "alice: the composer opens once her device is ready", () => !!document.querySelector("textarea.message-input-field"));
  check("both browsers run the device in a worker", (await alice.evaluate(() => window.workersMade)) >= 1);

  // Bob's first device, in his own browser: he asks into the server's group
  const bob = await open(contextB);
  if (!(await setUp(bob, "bob"))) throw new Error("bob could not set up");
  // Alice's open page asks her about him over her stream, with the digits he can read out. Nobody comes in before her press
  const row = `[data-people-to-let-in] [data-applicant="${PEOPLE.bob.id}"]`;
  await until(alice, "alice's page asks her about bob by itself", (at) => !!document.querySelector(`${at} button`), row, 90 * SECOND);
  check("bob is not in before the press", await bob.evaluate(() => !document.querySelector("textarea.message-input-field")));
  await alice.click("[data-people-to-let-in] summary");
  check("the row shows twenty digits", /^(\d{5} ){3}\d{5}$/.test(await alice.textContent(`${row} .identity-line code`)));
  await alice.click(`${row} button`);
  // And his page opens by itself with no message sent and no reload
  await until(bob, "bob's composer opens by itself once Alice has let him in", () => !!document.querySelector("textarea.message-input-field"), undefined, 90 * SECOND);

  // Alice writes, Bob reads on his own device, from the stream's content-free event
  await send(alice, "hello team, the word is quokka 4f9a");
  await until(bob, "bob sees alice's message, decrypted, under her name", ([needle, name]) => (document.querySelector(".chat-feed")?.textContent ?? "").includes(needle) && (document.querySelector(".chat-feed")?.textContent ?? "").includes(name), ["quokka 4f9a", PEOPLE.alice.name]);
  await send(bob, "and hello back from bob, 91c2 numbat");
  await until(alice, "alice sees bob's reply", (needle) => (document.querySelector(".chat-feed")?.textContent ?? "").includes(needle), "91c2 numbat");

  // A mention in another channel: Alice moves to #random and writes it; Bob stays in #general and sees the count on #random
  await alice.goto(`${origin}/servers/${S}/${RANDOM}`);
  await send(alice, `look at this <@${PEOPLE.bob.id}> it is about the okapi`);
  await until(alice, "alice's message in #random is sent", () => /okapi/.test(document.querySelector(".chat-feed")?.textContent ?? "") && !document.querySelector(".chat-feed .message-status:not(.message-status-sent), .chat-feed .message-retry"));
  await until(
    bob,
    "bob's channel list counts the mention on #random, from the decrypted token",
    () => [...document.querySelectorAll(".channel-column li")].find((li) => li.querySelector(".channel-name")?.textContent === "random")?.querySelector(".mention-badge")?.textContent === "1",
  );
  check("#general shows no mention count", await bob.evaluate(() => ![...document.querySelectorAll(".channel-column li")].find((li) => li.querySelector(".channel-name")?.textContent === "general")?.querySelector(".mention-badge")));

  // Search runs on the device
  await bob.fill("input.search-input", "okap");
  await until(bob, "bob's search finds the message in #random, the matched word marked", () => document.querySelector(".search-hit mark")?.textContent === "okapi" && (document.querySelector(".search-hit")?.textContent ?? "").includes("random"));
  await bob.fill("input.search-input", "zebra");
  await until(bob, "a word that is in no message finds nothing", () => !document.querySelector(".search-hit") && /No messages|No results|nothing/i.test(document.querySelector(".search-status")?.textContent ?? ""));
  check("the search reached no plaintext route", requests.every((r) => !/\/search/.test(r.path)), JSON.stringify(requests.filter((r) => /\/search/.test(r.path))));

  // Opening #random reads it: the count goes
  await bob.goto(`${origin}/servers/${S}/${RANDOM}`);
  await until(bob, "bob opens #random and reads the mention marked as his", () => /okapi/.test(document.querySelector(".chat-feed")?.textContent ?? "") && !!document.querySelector(".message-mentions-you"));
  await until(bob, "the mention count on #random clears once it is read", () => ![...document.querySelectorAll(".channel-column li")].find((li) => li.querySelector(".channel-name")?.textContent === "random")?.querySelector(".mention-badge"));

  // A reload straight after reading: the device, its group and what it has read are still there
  await bob.goto(`${origin}/`);
  await until(bob, "after a reload bob's device opens by itself and #general still reads", () => /quokka 4f9a/.test(document.querySelector(".chat-feed")?.textContent ?? ""));
  await bob.waitForTimeout(1500); // the counts are worked out on the device after the feed first draws
  check("after a reload #random shows no count", await bob.evaluate(() => ![...document.querySelectorAll(".channel-column li")].find((li) => li.querySelector(".channel-name")?.textContent === "random")?.querySelector(".mention-badge")));

  // The owner switches the server: her device seals the names, and every page then draws them from the names its own device opened
  const placeholders = ["Encrypted server", "Encrypted channel"];
  await alice.evaluate(() => window.switchServer());
  check("the owner's switch stored sealed names and no plain one", switched !== null && db.tables.channel.rows.every((r) => r.name === r.id));

  // Bob's page, before any key is sent: a neutral placeholder, never the row's id
  await bob.reload();
  await until(
    bob,
    "bob, who holds no name key yet, sees the placeholder and never a row's id",
    ([p, ids]) => {
      const title = document.querySelector(".channel-column h1")?.textContent ?? "";
      const list = [...document.querySelectorAll(".channel-column li .channel-name")].map((n) => n.textContent);
      const text = document.body.textContent ?? "";
      return title === p[0] && list.length === 2 && list.every((n) => n === p[1]) && ids.every((id) => !text.includes(id));
    },
    [placeholders, [S, GENERAL, RANDOM]],
  );

  // Alice's page opens again: her device sends the name key into the server's group, and Bob's open page takes it from the stream's event
  await alice.reload();
  await until(alice, "alice's page draws the server's name and its channels' names, from her own device", () => (document.querySelector(".channel-column h1")?.textContent ?? "") === "Crew" && [...document.querySelectorAll(".channel-column li .channel-name")].map((n) => n.textContent).join("|") === "general|random");
  await until(
    bob,
    "bob sees the real names once the key arrives in the group, with no reload",
    () => (document.querySelector(".channel-column h1")?.textContent ?? "") === "Crew" && [...document.querySelectorAll(".channel-column li .channel-name")].map((n) => n.textContent).join("|") === "general|random",
    undefined,
    90 * SECOND,
  );
  check("bob's page draws no row id", await bob.evaluate(([ids]) => ids.every((id) => !(document.body.textContent ?? "").includes(id)), [[S, GENERAL, RANDOM]]));

  // The search by name runs on the opened names, on his device
  await bob.fill("input.search-input", "rand");
  await until(bob, "bob's search by name finds #random, and the message search is not asked", () => document.querySelector("[data-search-channels]")?.textContent?.includes("random") === true && !document.querySelector("[data-search-channel]")?.textContent?.includes("general"));
  check("the search by name reached no route", requests.every((r) => !/\/search/.test(r.path)), JSON.stringify(requests.filter((r) => /\/search/.test(r.path))));
  await bob.fill("input.search-input", "");

  // What the server holds
  const dump = db.dump();
  for (const needle of ["Crew", "general", "random"]) check(`after the switch the database holds no "${needle}"`, !dump.includes(needle));
  for (const needle of ["quokka", "numbat", "okapi", "hello team", "hello back", PEOPLE.alice.name, PEOPLE.bob.name]) check(`the database holds no "${needle}"`, !dump.includes(needle));
  check("the database holds ciphertext rows", db.tables.e2eeMessage.rows.length >= 3 && db.tables.e2eeMessage.rows.every((r) => Buffer.isBuffer(r.ciphertext) || r.ciphertext instanceof Uint8Array));
  const wrote = requests.filter((r) => /^(POST|PATCH|PUT|DELETE)$/.test(r.method) && /^\/api\/servers\/[^/]+\/channels\/[^/]+\/messages/.test(r.path));
  check("no plaintext message route was written to", wrote.length === 0, JSON.stringify(wrote));
} catch (error) {
  console.log("run stopped:", error.message);
  failures += 1;
} finally {
  await browserA.close();
  await browserB.close();
  server.close();
  await vite.close();
}

if (process.env.E2EE_TRACE) for (const r of requests) console.log(`  trace ${r.who} ${r.method} ${r.path}`);
console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
