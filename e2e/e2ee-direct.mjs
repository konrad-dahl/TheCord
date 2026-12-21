#!/usr/bin/env node
// Two people use TheCord's encrypted direct messages in real headless Chrome sessions and the check follows the safety number
// through the moments it matters: the first conversation shows the number with its compare step (and does not ask again once it was
// compared or put off), and when the other person starts over with a new key the conversation stops, nothing can be sent until the
// person has acknowledged the change, and then it goes on. Both languages are run. The page is the messages page's workspace
// (EncryptedDirectWorkspace under E2eeProvider, DirectProvider and the rest, built with vite); the device is the real one (OpenMLS in
// a worker, the state sealed in IndexedDB); the server is the real /api/e2ee route handlers on the in-memory database the route tests
// use (a scratch database that exists only for the run), with the person's stream (SSE) on the same event bus the routes publish to.
// Only the session and the plaintext half of the conversation routes are stood in for.
//
//   node e2e/e2ee-direct.mjs        (E2EE_TRACE=1 prints every request and stream event; SHOTS_DIR=<folder> saves screenshots there)
//
// Needs, outside the repository's dependencies (nothing here is installed by the project):
//   PLAYWRIGHT_CORE   path to a playwright-core install (the folder that holds node_modules/playwright-core), or have it resolvable
//   CHROME_PATH       a Chrome or Chromium (a chrome-headless-shell works)
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, statSync } from "node:fs";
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
const shotsDir = process.env.SHOTS_DIR ? resolve(process.env.SHOTS_DIR) : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
process.env.E2EE_ENABLED = "true";
process.env.NEXT_PUBLIC_AUTH_MODE = "demo";

const CONVERSATION = "11111111-1111-4111-8111-111111111111";
const PEOPLE = { alice: { id: "u-alice", name: "Anna Svensson" }, bob: { id: "u-bob", name: "Bertil Karlsson" } };
const BOB = PEOPLE.bob.name;

// ---- the page, built ----

const outDir = mkdtempSync(join(tmpdir(), "e2ee-direct-"));
const shims = join(root, "e2e/e2ee-channels/shims");
await build({
  root: join(root, "e2e/e2ee-direct"),
  configFile: false,
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^next\/navigation$/, replacement: join(shims, "navigation.ts") },
      { find: /^next\/link$/, replacement: join(shims, "link.tsx") },
      { find: /^@prisma\/client$/, replacement: join(shims, "prisma-client.ts") },
      { find: /^@\//, replacement: `${join(root, "src")}/` },
    ],
  },
  define: { "process.env.NEXT_PUBLIC_AUTH_MODE": '"demo"' },
  base: "/",
  logLevel: "warn",
  css: { preprocessorOptions: { scss: { quietDeps: true, silenceDeprecations: ["import", "global-builtin", "mixed-decls"] } } },
  build: { outDir, emptyOutDir: true, target: "es2022", assetsInlineLimit: 0, minify: false },
  worker: { format: "es" },
});

// ---- the server: the real routes, run through vite's module loader with the app's session, database and gate stood in for ----

const hostShims = join(root, "e2e/e2ee-channels/host-shims.ts");
const hostDirect = join(root, "e2e/e2ee-direct/host-direct.ts");
const vite = await createViteServer({
  root,
  configFile: false,
  resolve: {
    alias: [
      { find: /^next\/headers$/, replacement: hostShims },
      { find: /^@\/lib\/prisma$/, replacement: hostShims },
      { find: /^@\/lib\/auth$/, replacement: hostShims },
      { find: /^@\/lib\/second-factor\/gate$/, replacement: hostShims },
      { find: /^@\/lib\/direct$/, replacement: hostDirect },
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
const { dictionary } = await vite.ssrLoadModule("/src/i18n/dictionary.ts");
const db = createFakeE2eeDb();
host.state.db = db;
db.tables.member.rows.push({ id: "m1", userId: PEOPLE.alice.id, serverId: "s1", role: "OWNER" }, { id: "m2", userId: PEOPLE.bob.id, serverId: "s1", role: "GUEST" });
const [one, two] = [PEOPLE.alice.id, PEOPLE.bob.id].sort();
db.tables.conversation.rows.push({ id: CONVERSATION, userOneId: one, userTwoId: two });

const requests = [];
const whoOf = (req) => (/(?:^|; )mock-user=bob/.test(req.headers.cookie ?? "") ? "bob" : "alice");
const json = (res, body, status = 200) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
const row = (who) => ({ id: CONVERSATION, other: { ...PEOPLE[who === "alice" ? "bob" : "alice"], avatarId: null }, last: null, unread: 0, e2eeGroupId: null, legacy: false });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".woff2": "font/woff2" };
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
      if (url.pathname === "/api/conversations/unread") return json(res, { total: 0 });
      if (url.pathname === `/api/conversations/${CONVERSATION}/messages`) return json(res, { messages: [] });
      if (url.pathname === "/api/conversations") return json(res, { conversations: [row(who)], unreadTotal: 0 });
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
    await shot(page, `failed-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}`);
    return false;
  }
}
const shot = async (page, name) => {
  if (!shotsDir) return;
  await page.screenshot({ path: join(shotsDir, `${name}.png`), fullPage: true });
};

const browserA = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
const browserB = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
const viewport = { width: 1100, height: 1000 };
/** A browser profile of its own (its own IndexedDB: a new device) signed in as one person. */
const person = async (browser, user) => {
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ name: "mock-user", value: user, url: origin }]);
  return context;
};
const open = async (context, lang = "en") => {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("  page error:", e.message));
  page.on("console", (m) => (m.type() === "error" ? console.log("  console error:", m.text().slice(0, 300)) : undefined));
  await page.goto(`${origin}/?lang=${lang}`);
  return page;
};
const composerThere = (page) => page.evaluate(() => !!document.querySelector("textarea.message-input-field"));
const send = async (page, text) => {
  await page.waitForSelector("textarea.message-input-field");
  await page.fill("textarea.message-input-field", text);
  await page.click("button.message-send");
};
const button = (page, label) => page.getByRole("button", { name: label, exact: false }).first();
/** The sixty digits a page shows: in the safety number block, or the second code of the changed-key warning. */
const digits = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s/g, "") ?? "", selector);
/** Whether a button of the page sits whole inside the region that holds it, so nobody has to scroll that region to find it. */
const inRegion = (page, label) =>
  page.evaluate((text) => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.includes(text));
    const region = b?.closest(".direct-sealed-top");
    if (!b || !region) return false;
    const r = b.getBoundingClientRect();
    const box = region.getBoundingClientRect();
    return r.top >= box.top && r.bottom <= box.bottom && r.height > 0;
  }, label);
const feedHas = (page, needle) => page.evaluate((n) => (document.querySelector(".chat-feed")?.textContent ?? "").includes(n), needle);

/** The first device of a person: the recovery key is shown, acknowledged, the device finishes. */
async function setUp(page, name) {
  const shown = await until(page, `${name}: the identity screen shows the recovery key`, () => !!document.querySelector(".e2ee-recovery code"));
  if (!shown) throw new Error(`${name} could not set up`);
  await page.click(".e2ee-ack input");
  await button(page, dictionary.en.e2ee.recoveryConfirm).click();
}
/** A person who has lost every device and the key starts over on a fresh browser: a new identity, the contacts are told. */
async function startOver(context, name, lang = "en") {
  const page = await open(context, lang);
  await until(page, `${name}: a fresh browser asks to enrol or start over`, (label) => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes(label)), dictionary.en.e2ee.enrolStartOver);
  await button(page, dictionary.en.e2ee.enrolStartOver).click();
  await setUp(page, `${name} (new key)`);
  await until(page, `${name} (new key): the conversation opens`, () => !!document.querySelector(".chat-feed") || !!document.querySelector("textarea.message-input-field") || !!document.querySelector(".e2ee-safety"));
  return page;
}

try {
  const contextA = await person(browserA, "alice");
  const contextB = await person(browserB, "bob");
  const e = dictionary.en.e2ee;
  const s = dictionary.sv.e2ee;

  // Both people set up their first device
  let alice = await open(contextA);
  await setUp(alice, "alice");
  await until(alice, "alice: her device is ready and the conversation says Bertil has not set up yet", () => /not set up encryption yet/.test(document.body.textContent ?? ""));
  let bob = await open(contextB);
  await setUp(bob, "bob");
  await bob.waitForTimeout(1500);

  // The first conversation: Alice's page makes the group and adds Bob; the safety number is put to her with its compare step
  await alice.reload();
  await until(alice, "alice, first conversation: the safety number is on screen without a click", () => !!document.querySelector(".e2ee-safety code"));
  const aliceNumber = await digits(alice, ".e2ee-safety code");
  check("the number is sixty digits", /^\d{60}$/.test(aliceNumber), aliceNumber);
  check("the first-conversation lead says why to compare", (await alice.textContent(".e2ee-safety .settings-lead")) === e.safetyFirstLead(BOB));
  check("the code to scan is drawn", await alice.evaluate(() => !!document.querySelector(".e2ee-safety .factor-qr svg")));
  check("the compare step offers The numbers match and Not now", (await button(alice, e.safetyMarkVerified).count()) === 1 && (await button(alice, e.safetyLater).count()) === 1);
  check("the composer is there beside the ask", await composerThere(alice));
  check("the compare buttons are in view without scrolling", (await inRegion(alice, e.safetyMarkVerified)) && (await inRegion(alice, e.safetyLater)));
  await shot(alice, "01-first-conversation-en");

  await bob.reload();
  await until(bob, "bob, first conversation: the safety number is on screen too", () => !!document.querySelector(".e2ee-safety code"));
  check("both phones show the same sixty digits", (await digits(bob, ".e2ee-safety code")) === aliceNumber);

  // Compared, and put off
  await button(alice, e.safetyMarkVerified).click();
  await until(alice, "alice: the numbers are marked as compared", (t) => document.querySelector(".e2ee-safety [role=status]")?.textContent === t, e.safetyVerified);
  await button(bob, e.safetyLater).click();
  await until(bob, "bob: Not now puts the number away", () => !document.querySelector(".e2ee-safety"));
  await alice.reload();
  await bob.reload();
  await until(alice, "alice, reloaded: the conversation opens", () => !!document.querySelector("textarea.message-input-field"));
  await until(bob, "bob, reloaded: the conversation opens", () => !!document.querySelector("textarea.message-input-field"));
  await alice.waitForTimeout(1000);
  check("alice is not asked again for a key she compared", await alice.evaluate(() => !document.querySelector(".e2ee-safety")));
  check("bob is not asked again for a key he put off", await bob.evaluate(() => !document.querySelector(".e2ee-safety")));
  await button(bob, dictionary.en.direct.safetyButton).click();
  await until(bob, "bob: the Safety number button still opens it", () => !!document.querySelector(".e2ee-safety code"));
  await button(bob, dictionary.en.direct.safetyButton).click();

  // A message goes through while the key is the first one
  await send(alice, "first words, the animal is a quokka 4f9a");
  await until(bob, "bob reads alice's message", () => /quokka 4f9a/.test(document.querySelector(".chat-feed")?.textContent ?? ""));

  // Bertil starts over on a new browser: a new identity, which Anna's open page does not know yet
  const contextB2 = await person(browserB, "bob");
  const bob2 = await startOver(contextB2, "bob");
  const newNumber = await (async () => {
    await until(bob2, "bob (new key): his page asks him to compare with Anna", () => !!document.querySelector(".e2ee-safety code"));
    return digits(bob2, ".e2ee-safety code");
  })();
  check("the new key gives another number", newNumber !== aliceNumber);
  await bob.close();

  // Anna tries to write on her open page: it is refused, nothing leaves the device and the warning replaces the composer
  const sealedBefore = db.tables.e2eeMessage.rows.length;
  await send(alice, "written after the key changed, the animal is a numbat 91c2");
  await until(alice, "alice: the warning replaces the composer when the key changed under an open page", () => !!document.querySelector(".e2ee-warning-box") && !document.querySelector("textarea.message-input-field"));
  check("nothing was sent after the key changed", db.tables.e2eeMessage.rows.length === sealedBefore && !db.dump().includes("numbat"));
  const warning = await alice.evaluate(() => ({ codes: [...document.querySelectorAll(".e2ee-warning-box code")].map((c) => c.textContent.replace(/\s/g, "")), qr: !!document.querySelector(".e2ee-warning-box .factor-qr svg"), text: document.querySelector(".e2ee-warning-box")?.textContent ?? "" }));
  check("the warning shows the number from before and the new one", warning.codes[0] === aliceNumber && warning.codes[1] === newNumber, JSON.stringify(warning.codes));
  check("the warning shows the code of the new key and says how to compare", warning.qr && warning.text.includes(e.contactChangedTitle(BOB)) && warning.text.includes(e.contactCompare(BOB)));
  check("the warning offers to accept after comparing and to accept without", (await button(alice, e.contactAcceptVerified).count()) === 1 && (await button(alice, e.contactAccept).count()) >= 1);
  check("the accept buttons of the warning are in view without scrolling", (await inRegion(alice, e.contactAcceptVerified)) && (await inRegion(alice, e.contactAccept)));
  await shot(alice, "02-key-changed-blocked-en");
  // On a phone the warning scrolls inside its region and the buttons can be reached and pressed
  await alice.setViewportSize({ width: 390, height: 800 });
  await alice.waitForTimeout(500);
  await button(alice, e.contactAcceptVerified).scrollIntoViewIfNeeded();
  const phoneBox = await button(alice, e.contactAcceptVerified).boundingBox();
  check("on a phone the accept button can be scrolled into view", !!phoneBox && phoneBox.y >= 0 && phoneBox.y + phoneBox.height <= 800 && phoneBox.x >= 0 && phoneBox.x + phoneBox.width <= 390, JSON.stringify(phoneBox));
  await shot(alice, "06-key-changed-blocked-phone-en");
  await alice.setViewportSize(viewport);

  // A reload does not open the way: the conversation stays closed until the change is acknowledged
  await alice.reload();
  await until(alice, "alice, reloaded: the warning is still there and the composer is not", () => !!document.querySelector(".e2ee-warning-box") && !document.querySelector("textarea.message-input-field"));

  // Acknowledged without comparing: the conversation goes on, and the new key is put to her to compare
  await button(alice, e.contactAccept).click();
  await until(alice, "alice: after acknowledging, the composer is back", () => !!document.querySelector("textarea.message-input-field") && !document.querySelector(".e2ee-warning-box"));
  await until(alice, "alice: the new key is put to her to compare, in the first-conversation words", ([lead]) => document.querySelector(".e2ee-safety .settings-lead")?.textContent === lead, [e.safetyFirstLead(BOB)]);
  check("the new number on Anna's page is the one Bertil's page shows", (await digits(alice, ".e2ee-safety code")) === newNumber);
  await send(alice, "after acknowledging, the animal is an okapi 6d02");
  await until(alice, "alice: her message after the acknowledgement is stored (two sent marks, no retry)", () => /okapi 6d02/.test(document.querySelector(".chat-feed")?.textContent ?? "") && document.querySelectorAll(".chat-feed .message-status-sent").length >= 2 && !document.querySelector(".chat-feed .message-retry"));
  await alice.waitForTimeout(1500);
  check("her message stays sent, with no retry mark", await alice.evaluate(() => !document.querySelector(".chat-feed .message-retry")));
  await alice.waitForTimeout(4000);
  await shot(alice, "05-after-acknowledging-en");
  if (process.env.E2E_STOP === "ack") throw new Error("stopped on request");
  await bob2.reload();
  await until(bob2, "bob (new key) reads what Anna wrote after acknowledging", () => /okapi 6d02/.test(document.querySelector(".chat-feed")?.textContent ?? ""), undefined, 90 * SECOND);
  check("what she wrote before the change is not on Bertil's new device", !(await feedHas(bob2, "quokka")));

  // The same in Swedish: a second change, compared and accepted at once
  await bob2.close();
  const contextB3 = await person(browserB, "bob");
  const bob3 = await startOver(contextB3, "bob", "en");
  await bob3.goto(`${origin}/?lang=sv`);
  await until(bob3, "bob (third key, Swedish): the first-conversation ask is in Swedish", ([lead]) => document.querySelector(".e2ee-safety .settings-lead")?.textContent === lead, [s.safetyFirstLead(PEOPLE.alice.name)]);
  check("bob's Swedish compare step has Numren stämmer and Inte nu", (await button(bob3, s.safetyMarkVerified).count()) === 1 && (await button(bob3, s.safetyLater).count()) === 1);
  const thirdNumber = await digits(bob3, ".e2ee-safety code");
  await shot(bob3, "03-first-conversation-sv");

  await alice.goto(`${origin}/?lang=sv`);
  await until(alice, "alice (Swedish): the warning is in Swedish and the composer is closed", ([title]) => document.querySelector(".e2ee-warning-box h3")?.textContent === title && !document.querySelector("textarea.message-input-field"), [s.contactChangedTitle(BOB)]);
  const svWarning = await alice.evaluate(() => ({ codes: [...document.querySelectorAll(".e2ee-warning-box code")].map((c) => c.textContent.replace(/\s/g, "")), text: document.querySelector(".e2ee-warning-box")?.textContent ?? "" }));
  check("the Swedish warning has the compare text and both buttons", svWarning.text.includes(s.contactCompare(BOB)) && svWarning.text.includes(s.contactAcceptVerified) && svWarning.text.includes(s.contactAccept) && svWarning.text.includes(s.contactKeep));
  check("the Swedish warning shows the number from before and the third one", svWarning.codes[0] === newNumber && svWarning.codes[1] === thirdNumber, JSON.stringify(svWarning.codes));
  await shot(alice, "04-key-changed-blocked-sv");
  await button(alice, s.contactAcceptVerified).click();
  await until(alice, "alice (Swedish): after comparing and accepting, the composer is back", () => !!document.querySelector("textarea.message-input-field") && !document.querySelector(".e2ee-warning-box"));
  await alice.waitForTimeout(1000);
  check("a key accepted after comparing is not asked about again", await alice.evaluate(() => !document.querySelector(".e2ee-safety")));
  await button(alice, dictionary.sv.direct.safetyButton).click();
  await until(alice, "alice (Swedish): the new key stands as compared", (t) => document.querySelector(".e2ee-safety [role=status]")?.textContent === t, s.safetyVerified);

  // What the server holds
  const dump = db.dump();
  for (const needle of ["quokka", "numbat", "okapi", "first words", "after acknowledging", PEOPLE.alice.name, PEOPLE.bob.name]) check(`the database holds no "${needle}"`, !dump.includes(needle));
  check("the database holds ciphertext rows", db.tables.e2eeMessage.rows.length >= 2 && db.tables.e2eeMessage.rows.every((r) => Buffer.isBuffer(r.ciphertext) || r.ciphertext instanceof Uint8Array));
  check("no plaintext conversation route was written to", requests.filter((r) => /^(POST|PATCH|PUT|DELETE)$/.test(r.method) && /^\/api\/conversations\/[^/]+\/messages/.test(r.path)).length === 0);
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
