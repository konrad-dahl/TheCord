#!/usr/bin/env node
// An encrypted call on a real media server: a throwaway LiveKit container of the version production runs, on ports of its own and on
// the loopback address only, with real headless Chrome sessions, real sound (a WAV file for a microphone) and the app's own pages,
// device, key follower and media client (EncryptedServerWorkspace and everything under it). The server is the real /api/e2ee and voice
// route handlers on in-memory databases. It never talks to the media server that serves the site, and stops if a port is taken.
//
//   node e2e/e2ee-voice.mjs          the whole check (some minutes)
//   node e2e/e2ee-voice.mjs --dry    builds the page and runs the routes, with no container and no browser
//   node e2e/e2ee-voice.mjs --bob=firefox    the whole check with bob in Firefox and the others in Chrome. Bob's sound is encrypted by a
//                                    script transform there, so what happens when that cannot be set up is checked as well
//   node e2e/e2ee-voice.mjs --bob=webkit     the same with WebKit, or what the page tells bob when that build cannot make these calls
//
// Needs, outside the repository's dependencies (nothing here is installed by the project):
//   PLAYWRIGHT_CORE   path to a playwright-core install (the folder that holds node_modules/playwright-core), or have it resolvable
//   CHROME_PATH       a Chrome or Chromium that can play and take sound
//   BOB_PATH          with --bob: the Firefox or WebKit that Playwright makes, and
//   BOB_PLAYWRIGHT_CORE   the playwright-core that goes with it (PLAYWRIGHT_CORE when it is the same)
//   docker            with the image below already on the machine: nothing is downloaded
//   tcpdump           through `sudo -n`, for the size of the packets; VOICE_NO_PCAP=1 leaves that part out, and says so
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { build, createServer as createViteServer } from "vite";
import react from "@vitejs/plugin-react";

const DRY = process.argv.includes("--dry");
/** The browser bob is in. The others are always in Chrome: the listener with no key reads the frames the way only Chrome lets a page. */
const BOBS = /^--bob=(.*)$/.exec(process.argv.find((arg) => arg.startsWith("--bob=")) ?? "--bob=chrome")[1];
if (!["chrome", "firefox", "webkit"].includes(BOBS)) {
  console.error("--bob is firefox or webkit");
  process.exit(2);
}
const IMAGE = "livekit/livekit-server:v1.14.0";
// Production's are 7880 and up
const SIGNAL = 17880;
const MEDIA_TCP = 17881;
const MEDIA_UDP = 17882;
const CONTAINER = `thecord-e2e-livekit-${process.pid}`;

const root = resolve(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "e2ee-voice-"));
const cleanUps = [() => rmSync(scratch, { recursive: true, force: true })];
let cleaned = false;
const cleanUp = () => {
  if (cleaned) return;
  cleaned = true;
  for (const undo of cleanUps.reverse()) {
    try {
      undo();
    } catch (error) {
      console.log("cleaning up:", error.message);
    }
  }
};
process.on("exit", cleanUp);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

const KEY = "e2echeck";
const SECRET = randomBytes(24).toString("hex");
Object.assign(process.env, {
  E2EE_ENABLED: "true",
  NEXT_PUBLIC_AUTH_MODE: "demo",
  LIVEKIT_URL: `ws://127.0.0.1:${SIGNAL}`,
  LIVEKIT_API_URL: `http://127.0.0.1:${SIGNAL}`,
  LIVEKIT_API_KEY: KEY,
  LIVEKIT_API_SECRET: SECRET,
});

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures += 1;
  return ok;
};
/** Something worth knowing that the design does not rest on. */
const note = (text) => console.log(`note ${text}`);

// ---- the page, built ----

const outDir = join(scratch, "page");
const shims = join(root, "e2e/e2ee-channels/shims");
await build({
  root: join(root, "e2e/e2ee-voice"),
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
  build: { outDir, emptyOutDir: true, target: "es2022", assetsInlineLimit: 0, minify: false, chunkSizeWarningLimit: 10_000 },
  worker: { format: "es" },
});

// ---- the server: the real routes, run through vite's module loader with the app's session, databases and gate stood in for ----

const hostShims = join(root, "e2e/e2ee-voice/host-shims.ts");
const vite = await createViteServer({
  root,
  configFile: false,
  resolve: {
    alias: [
      { find: /^next\/headers$/, replacement: hostShims },
      { find: /^@\/lib\/prisma$/, replacement: hostShims },
      { find: /^(\.\/|\.\.\/)prisma$/, replacement: hostShims },
      { find: /^@\/lib\/auth$/, replacement: hostShims },
      { find: /^@\/lib\/second-factor\/gate$/, replacement: hostShims },
      { find: /^vitest$/, replacement: join(root, "e2e/e2ee-voice/shims/vitest.ts") },
      { find: /^@\//, replacement: `${join(root, "src")}/` },
    ],
  },
  appType: "custom",
  logLevel: "error",
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const load = (path) => vite.ssrLoadModule(path);
const { state, inVoice, NextRequest } = await load("/e2e/e2ee-voice/host-shims.ts");
const { SERVER, LOUNGE, PEOPLE, CHANNELS, personOf } = await load("/e2e/e2ee-voice/ids.ts");
const { createFakeE2eeDb } = await load("/src/__tests__/fake-e2ee-db.ts");
const { createFakeVoiceDb } = await load("/src/__tests__/fake-voice-db.ts");
const { routeFetch } = await load("/src/__tests__/e2ee-route-fetch.ts");
const { call } = await load("/src/__tests__/e2ee-helpers.ts");
const { subscribeUser } = await load("/src/lib/realtime/direct.ts");
const { isFor, subscribe, toWire } = await load("/src/lib/realtime/bus.ts");
const { announceRemovals } = await load("/src/lib/e2ee-server/removal.ts");
const { endUnencryptedCalls } = await load("/src/lib/voice-db.ts");
const { connectionsIn, signJwt } = await load("/src/lib/voice/livekit.ts");
const { readVoiceConfig } = await load("/src/lib/voice/config.ts");
const voiceRoute = await load("/src/app/api/servers/[id]/channels/[channelId]/voice/route.ts");
const listRoute = await load("/src/app/api/servers/[id]/voice/route.ts");
const webhookRoute = await load("/src/app/api/voice/webhook/route.ts");

const e2ee = createFakeE2eeDb();
const voice = createFakeVoiceDb();
Object.assign(state, { e2ee, voice });
voice.addServer(SERVER, PEOPLE.alice.id);
for (const { id, kind } of CHANNELS) {
  voice.addChannel(id, SERVER, kind);
  e2ee.tables.channel.rows.push({ id, serverId: SERVER, name: id, isPrivate: false });
}
for (const { id, name, role } of Object.values(PEOPLE)) {
  voice.addUser(id, name);
  voice.join(id, SERVER, role);
  e2ee.tables.member.rows.push({ id: `member-${id}-${SERVER}`, userId: id, serverId: SERVER, role });
}
/** A kick as far as the databases and the devices see it. The media server is told nothing, as one that keeps the person on would have it. */
async function removeFromServer(userId) {
  e2ee.tables.member.rows = e2ee.tables.member.rows.filter((row) => row.userId !== userId);
  voice.members.splice(voice.members.findIndex((row) => row.userId === userId), 1);
  await announceRemovals({ serverId: SERVER });
}

const inRoom = () => voice.voice.map((row) => row.userId);
const asJson = (res, body, status = 200) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
const voiceCall = async (handler, who, method, channelId, body) =>
  inVoice(() => call(handler, who, { method, url: "http://localhost/api/voice", params: { id: SERVER, channelId }, headers: { origin: "http://localhost" }, body }));

/** What the media server reported, and whether the app is told. A dropped report is a webhook that does not reach the app. */
const reports = [];
let webhookOn = true;

/** What an app server that means harm does to the answer of a join. The honest one leaves it alone. */
let hostile = (_who, answer) => answer;

const MIME = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css" };
const stream = (req, res, listen) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" }).write(": open\n\n");
  req.on("close", listen((event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)));
};
const server = createHttpServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const who = personOf(req.headers.cookie);
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
      if (url.pathname === "/api/voice/webhook") {
        reports.push(JSON.parse(body));
        if (!webhookOn) return asJson(res, { ok: true });
        const answer = await inVoice(() => webhookRoute.POST(new NextRequest("http://localhost/api/voice/webhook", { method: "POST", headers: { authorization: req.headers.authorization ?? "" }, body })));
        return asJson(res, await answer.json(), answer.status);
      }
      if (url.pathname.startsWith("/api/e2ee")) {
        const answer = await routeFetch(who)(url.pathname + url.search, { method: req.method, ...(body ? { body } : {}) });
        return res.writeHead(answer.status, { "content-type": "application/json", "cache-control": "no-store" }).end(Buffer.from(await answer.arrayBuffer()));
      }
      if (url.pathname === "/api/me/stream") return stream(req, res, (send) => subscribeUser(PEOPLE[who].id, send));
      if (url.pathname === `/api/servers/${SERVER}/stream`) return stream(req, res, (send) => subscribe(SERVER, (event) => isFor(event, PEOPLE[who].id) && send(toWire(event))));
      const inCall = /^\/api\/servers\/[^/]+\/channels\/([^/]+)\/voice$/.exec(url.pathname);
      if (inCall) {
        const { status, data } = await voiceCall(voiceRoute[req.method], who, req.method, inCall[1], body);
        return asJson(res, req.method === "POST" && status === 200 ? hostile(who, data) : data, status);
      }
      if (url.pathname === `/api/servers/${SERVER}/voice`) {
        const { status, data } = await voiceCall(listRoute.GET, who, "GET", LOUNGE);
        return asJson(res, data, status);
      }
      if (url.pathname === `/api/servers/${SERVER}/channels`) return asJson(res, { channels: CHANNELS });
      if (url.pathname === `/api/servers/${SERVER}/members`) {
        return asJson(res, { members: Object.values(PEOPLE).filter(({ id }) => voice.members.some((m) => m.userId === id)).map(({ id, name, role }) => ({ user: { id, name, avatarId: null }, role })) });
      }
      if (/\/messages$/.test(url.pathname) && req.method === "GET") return asJson(res, { messages: [] });
      return asJson(res, {});
    }
    const full = join(outDir, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
    const target = full.startsWith(outDir) && existsSync(full) && statSync(full).isFile() ? full : join(outDir, "index.html");
    res.writeHead(200, { "content-type": MIME[extname(target)] ?? "application/octet-stream", "cache-control": "no-store" }).end(readFileSync(target));
  } catch (error) {
    console.log("host error:", error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const { port } = server.address();
const origin = `http://localhost:${port}`;

const finish = async () => {
  server.closeAllConnections();
  server.close();
  await vite.close();
  cleanUp();
  console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
};

if (DRY) {
  const legacy = await voiceCall(voiceRoute.POST, "bob", "POST", LOUNGE);
  check("a client that does not encrypt is refused at the join", legacy.status === 409 && legacy.data.code === "end_to_end_required", JSON.stringify(legacy.data));
  const deviceId = "11111111-1111-4111-8111-111111111111";
  const join = () => voiceCall(voiceRoute.POST, "bob", "POST", LOUNGE, { deviceId, voiceE2ee: 1 });
  check("a device outside the group is refused", (await join()).data.code === "device_not_in_group");
  e2ee.tables.e2eeDevice.rows.push({ id: deviceId, userId: PEOPLE.bob.id, revokedAt: null });
  e2ee.tables.e2eeGroup.rows.push({ id: "g1", serverId: SERVER, channelId: null, closedAt: null });
  e2ee.tables.e2eeGroupMember.rows.push({ id: "gm1", groupId: "g1", deviceId, userId: PEOPLE.bob.id });
  const joined = await join();
  check("one in the group gets a token, and is on the list", joined.status === 200 && Boolean(joined.data.token) && inRoom().includes(PEOPLE.bob.id), JSON.stringify(joined.data));
  const listed = await voiceCall(listRoute.GET, "alice", "GET", LOUNGE);
  check("the list the page reads has them", listed.data.available === true && listed.data.participants?.length === 1, JSON.stringify(listed.data));
  const page = await (await fetch(origin)).text();
  check("the page is served", page.includes('<script type="module"'));
  await finish();
}

// ---- the media server ----

const require = createRequire(process.env.PLAYWRIGHT_CORE ? join(process.env.PLAYWRIGHT_CORE, "noop.js") : import.meta.url);
const { chromium } = require("playwright-core");
const executablePath = process.env.CHROME_PATH;
if (!executablePath || !existsSync(executablePath)) {
  console.error("Set CHROME_PATH to a Chrome or Chromium binary.");
  process.exit(2);
}
if (BOBS !== "chrome" && !existsSync(process.env.BOB_PATH ?? "")) {
  console.error(`Set BOB_PATH to Playwright's ${BOBS}.`);
  process.exit(2);
}
const bobs = BOBS === "chrome" ? null : createRequire(join(process.env.BOB_PLAYWRIGHT_CORE ?? process.env.PLAYWRIGHT_CORE ?? root, "noop.js"))("playwright-core")[BOBS];
// A run that was killed could not take its container away: the name holds the run's process, and one whose process is gone is removed
for (const name of execFileSync("docker", ["ps", "-a", "--filter", "name=^thecord-e2e-livekit-", "--format", "{{.Names}}"], { encoding: "utf8" }).split("\n")) {
  const run = /^thecord-e2e-livekit-(\d+)$/.exec(name)?.[1];
  if (run && !existsSync(`/proc/${run}`)) execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
}
const answers = (at) =>
  new Promise((done) => {
    const socket = connect(at, "127.0.0.1", () => (socket.destroy(), done(true)));
    socket.on("error", () => done(false));
  });
for (const at of [SIGNAL, MEDIA_TCP]) {
  if (await answers(at)) {
    console.error(`Something answers on port ${at} already. Nothing was started.`);
    process.exit(2);
  }
}
try {
  execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" });
} catch {
  console.error(`The image ${IMAGE} is not on this machine, and this check downloads nothing.`);
  process.exit(2);
}
// The host's network, so that the server reaches this script's webhook; everything it listens on is on the loopback address
const config = JSON.stringify({
  port: SIGNAL,
  bind_addresses: ["127.0.0.1"],
  rtc: { tcp_port: MEDIA_TCP, udp_port: MEDIA_UDP, use_external_ip: false, enable_loopback_candidate: true, interfaces: { includes: ["lo"] } },
  keys: { [KEY]: SECRET },
  webhook: { api_key: KEY, urls: [`http://127.0.0.1:${port}/api/voice/webhook`] },
});
cleanUps.push(() => execFileSync("docker", ["rm", "-f", CONTAINER], { stdio: "ignore" }));
execFileSync(
  "docker",
  // The configuration holds this run's secret: by name, so that it is in no process list
  ["run", "-d", "--name", CONTAINER, "--network", "host", "--memory", "256m", "--cpus", "1", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "-e", "LIVEKIT_CONFIG", IMAGE, "--node-ip", "127.0.0.1"],
  { env: { ...process.env, LIVEKIT_CONFIG: config }, stdio: "ignore" },
);
const mediaUp = async () => {
  for (let i = 0; i < 60; i++) {
    if (await fetch(`http://127.0.0.1:${SIGNAL}`).then((r) => r.ok, () => false)) return true;
    await sleep(500);
  }
  return false;
};
if (!check("the throwaway media server is up", await mediaUp(), "see docker logs")) await finish();

// ---- the people ----

/** Something like speech: tones that come and go, then nothing. Each person's own, so that no echo canceller takes one for another. */
function microphone(name, pitch, loud, quiet) {
  const rate = 48_000;
  const samples = Math.round(rate * (loud + quiet));
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < rate * loud; i++) {
    const t = i / rate;
    const syllable = Math.abs(Math.sin(2 * Math.PI * 3 * t));
    const tone = [1, 2, 3, 5].reduce((sum, n) => sum + Math.sin(2 * Math.PI * pitch * n * (1 + 0.02 * Math.sin(9 * t)) * t) / n, 0);
    wav.writeInt16LE(Math.round(tone * syllable * 9_000), 44 + i * 2);
  }
  const file = join(scratch, `${name}.wav`);
  writeFileSync(file, wav);
  return file;
}
const SOUND = { alice: [140, 1.5, 1.5], bob: [190, 1.1, 1.7], carol: [240, 0.9, 1.3] };
const browsers = [];
/** Bob in a browser of another make. Firefox's own fake microphone is a tone that never pauses, so silence is made in the page (`silent`). */
async function launchBob() {
  if (BOBS === "webkit") return bobs.launch({ executablePath: process.env.BOB_PATH });
  return bobs.launch({
    executablePath: process.env.BOB_PATH,
    firefoxUserPrefs: {
      "media.navigator.streams.fake": true,
      "media.navigator.permission.disabled": true,
      "media.navigator.audio.fake_frequency": 300,
      // There is no sound card here, and without one nothing that measures sound would start: the library's own pretended one
      "media.cubeb.force_mock_context": true,
      "media.autoplay.default": 0,
      "media.autoplay.blocking_policy": 0,
      // The addresses of this machine as they are: the media server listens on the loopback one only
      "media.peerconnection.ice.loopback": true,
      "media.peerconnection.ice.obfuscate_host_addresses": false,
      "dom.ipc.processCount": 1,
    },
  });
}
async function person(name) {
  const other = name === "bob" && bobs !== null;
  const browser = other ? await launchBob() : await chromium.launch({
    executablePath,
    args: [
      "--no-sandbox",
      "--disable-gpu",
      "--js-flags=--max-old-space-size=256",
      "--autoplay-policy=no-user-gesture-required",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${microphone(name, ...SOUND[name])}`,
    ],
  });
  browsers.push(browser);
  // Only Chrome's permission has a name here. Firefox is told by a preference
  const context = await browser.newContext(other ? {} : { permissions: ["microphone"] });
  await context.addCookies([{ name: "mock-user", value: name, url: origin }]);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log(`  ${name}, page error:`, error.message));
  page.on("console", (message) => message.type() === "error" && console.log(`  ${name}, console:`, message.text().replace(/access_token=[^&\s']+/g, "access_token=(left out)").slice(0, 300)));
  return page;
}
async function until(page, name, fn, arg, timeout = 60_000) {
  try {
    await page.waitForFunction(fn, arg, { timeout, polling: 100 });
    return check(name, true);
  } catch {
    const shown = await page.evaluate(() => (document.body.textContent ?? "").slice(0, 500)).catch(() => "(page gone)");
    return check(name, false, `the page showed: ${shown}`);
  }
}
const ask = (page, what, ...args) => page.evaluate(([name, given]) => window.check[name](...given), [what, args]);
const ringing = (name) => [...document.querySelectorAll(".voice-panel .voice-member.is-speaking .voice-member-name")].some((el) => el.textContent.startsWith(name));
/** The ring is on whoever this page's own meter hears in the sound it decoded. */
const hears = (page, listener, speaker, when, timeout = 40_000) => until(page, `${listener} hears ${speaker} ${when}`, ringing, PEOPLE[speaker].name, timeout);
async function hearsNot(page, listener, speaker, when, ms = 9_000) {
  const end = Date.now() + ms;
  let heard = false;
  while (!heard && Date.now() < end) {
    heard = await page.evaluate(ringing, PEOPLE[speaker].name);
    await sleep(80);
  }
  check(`${listener} hears nothing of ${speaker} ${when}`, !heard);
}
const both = (a, b, when, timeout) => Promise.all([hears(a, "alice", "bob", when, timeout), hears(b, "bob", "alice", when, timeout)]);
const press = (page, label) => page.locator(".voice-panel").getByRole("button", { name: label, exact: true }).click();
/** The owner's one press that lets somebody into the server's group, on her page of a text channel: it asks her by itself. */
async function letIn(page, name) {
  const row = `[data-people-to-let-in] [data-applicant="${PEOPLE[name].id}"]`;
  if (!(await until(page, `alice's page asks her about ${name} by itself`, (at) => !!document.querySelector(`${at} button`), row, 90_000))) throw new Error("nobody to let in");
  await page.click("[data-people-to-let-in] summary");
  check(`with ${name}'s identity in twenty digits`, /^(\d{5} ){3}\d{5}$/.test(await page.textContent(`${row} .identity-line code`)));
  await page.click(`${row} button`);
}
/** A member's page: the device is set up in the text channel, and the call is joined from the voice channel. Whoever is not the owner comes in on a press of hers. */
async function setUp(page, name, owner) {
  await page.goto(origin);
  if (!(await until(page, `${name}'s device shows its recovery key`, () => !!document.querySelector(".e2ee-recovery code")))) throw new Error("no set-up");
  await page.click(".e2ee-ack input");
  await page.getByRole("button", { name: "Finish set-up" }).click();
  if (owner) await letIn(owner, name);
  if (!(await until(page, `${name}'s device is in the server's group`, () => !!document.querySelector("textarea.message-input-field"), undefined, 90_000))) throw new Error("not in the group");
}
async function enter(page, name) {
  await page.goto(`${origin}/servers/${SERVER}/${LOUNGE}`);
  await press(page, "Join the call");
  // Without the call there is nothing to check after it
  if (!(await until(page, `${name} is in the call, and the room says that it is encrypted`, () => /End-to-end encrypted\./.test(document.querySelector(".voice-footer")?.textContent ?? ""), undefined, 30_000))) throw new Error("no call");
}
/** A token the app would not make: the operator's own. */
const operatorToken = (room, identity, grants = {}, over = {}) =>
  signJwt(SECRET, { iss: KEY, sub: identity, exp: Math.floor(Date.now() / 1000) + 600, ...over, video: { room, roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false, ...grants } });
const mediaUrl = process.env.LIVEKIT_URL;
const connections = () => connectionsIn(readVoiceConfig(), LOUNGE);
const eventually = async (test, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return true;
    await sleep(250);
  }
  return false;
};

/** The RTP packets in a capture of the loopback interface: when it came, who sent it (the stream's number), its extensions and the size of the rest. */
function* rtpIn(file) {
  const pcap = readFileSync(file);
  for (let at = 24; at + 16 <= pcap.length; ) {
    const length = pcap.readUInt32LE(at + 8);
    const time = pcap.readUInt32LE(at) + pcap.readUInt32LE(at + 4) / 1e6;
    const packet = pcap.subarray(at + 16, at + 16 + length);
    at += 16 + length;
    if (packet.length < 14 + 20 + 8 + 12 || packet.readUInt16BE(12) !== 0x0800) continue;
    const udp = 14 + (packet[14] & 15) * 4;
    const rtp = packet.subarray(udp + 8);
    // Version 2, and not one of the control packets
    if (packet[14 + 9] !== 17 || rtp[0] >> 6 !== 2 || (rtp[1] >= 192 && rtp[1] <= 223)) continue;
    let start = 12 + (rtp[0] & 15) * 4;
    const extensions = [];
    if (rtp[0] & 16) {
      const words = rtp.readUInt16BE(start + 2);
      const short = rtp.readUInt16BE(start) === 0xbede;
      for (let i = start + 4, end = i + words * 4; i < end; ) {
        const id = short ? rtp[i] >> 4 : rtp[i];
        if (id === 0) i += 1;
        else {
          extensions.push(id);
          i += short ? (rtp[i] & 15) + 2 : rtp[i + 1] + 2;
        }
      }
      start += 4 + words * 4;
    }
    yield { time, ssrc: rtp.readUInt32BE(8), inbound: packet.readUInt16BE(udp + 2) === MEDIA_UDP, extensions, size: rtp.length - start };
  }
}

/** The packets that reach the media server while `work` runs, or null where the wire is not read. */
async function wire(work) {
  if (process.env.VOICE_NO_PCAP) return void (await work()) ?? null;
  const file = join(scratch, "wire.pcap");
  const dump = spawn("sudo", ["-n", "tcpdump", "-i", "lo", "-U", "-w", file, `udp port ${MEDIA_UDP}`], { stdio: "ignore" });
  const died = new Promise((done) => dump.on("exit", (code) => done(code ?? 0)));
  const early = await Promise.race([died, sleep(1_000).then(() => null)]);
  if (!check("the wire can be read (sudo -n tcpdump)", early === null, "give it, or set VOICE_NO_PCAP=1")) return void (await work()) ?? null;
  await work();
  dump.kill("SIGTERM");
  await died;
  execFileSync("sudo", ["-n", "chmod", "a+r", file]);
  const packets = [...rtpIn(file)].filter((packet) => packet.inbound);
  execFileSync("sudo", ["-n", "rm", "-f", file]);
  return packets;
}
/** What the packets of one person look like from the outside: of one size, and with no word of how loud it is. */
async function sameSize(page, name, packets) {
  const { ssrc, extensions } = await ask(page, "outgoing");
  const own = packets.filter((packet) => packet.ssrc === ssrc);
  const sizes = new Map();
  for (const { size } of own) sizes.set(size, (sizes.get(size) ?? 0) + 1);
  check(`${name}'s packets are of one size through speech and silence`, own.length > 300 && sizes.size === 1, `${own.length} packets, bytes and how many: ${JSON.stringify([...sizes])}`);
  const seconds = new Map();
  for (const { time } of own) seconds.set(Math.floor(time - own[0].time), (seconds.get(Math.floor(time - own[0].time)) ?? 0) + 1);
  note(`${name}'s packets in each second: ${[...seconds.values()].join(" ")}`);
  note(`${name}'s ${own.length} packets on the wire: ${[...sizes.keys()].join(", ")} bytes each after the header`);
  // Firefox offers to be told a mixer's levels (csrc-audio-level), which nobody sends: what it says of its own sound is the other one
  const offered = new Map(extensions.map((line) => /^a=extmap:(\d+)\S* (\S+)/.exec(line)).filter(Boolean).map(([, id, uri]) => [Number(id), uri]));
  const sent = new Set(own.flatMap((packet) => packet.extensions));
  check(`and ${name}'s carry no loudness`, ![...offered.values()].some((uri) => uri.includes("ssrc-audio-level")) && [...sent].every((id) => offered.has(id) && !offered.get(id).includes("audio-level")), JSON.stringify({ offered: [...offered], sent: [...sent] }));
}

/**
 * The nonces of one person's frames as the listener with no key saw them, held against the rule by which a frame is refused as one that
 * was played before: a timestamp that comes twice, or one ten seconds or more behind the newest of its stream. For a second after a
 * microphone is closed the media server sends silence of its own in the person's place, always the same frame and with no nonce: those
 * are counted apart, and anything else without a nonce would show as `strange`.
 */
function refusedAsPlayed(frames) {
  const streams = new Map();
  let refused = 0;
  let back = 0;
  const filler = new Map();
  for (const { bytes, tail } of frames) {
    if (tail[0] !== 12) {
      filler.set(bytes, (filler.get(bytes) ?? 0) + 1);
      continue;
    }
    const nonce = Buffer.from(bytes.slice(-14, -2), "latin1");
    const ssrc = nonce.readUInt32BE(0);
    const at = nonce.readUInt32BE(4);
    const stream = streams.get(ssrc) ?? { newest: at, seen: new Set() };
    streams.set(ssrc, stream);
    const ahead = (at - stream.newest) | 0;
    if (stream.seen.has(at) || ahead <= -480_000) refused += 1;
    if (ahead < 0) back += 1;
    else stream.newest = at;
    stream.seen.add(at);
  }
  // Opus's own frame of silence begins like this
  const strange = [...filler.keys()].filter((bytes) => !bytes.startsWith("\xf8\xff\xfe")).length;
  const fromServer = [...filler.values()].reduce((sum, n) => sum + n, 0);
  return { frames: frames.length - fromServer, streams: streams.size, back, refused, fromServer, strange };
}
/** The longest time, in ms, that the ring was off somebody while `ms` went by. */
async function longestGap(page, speaker, ms) {
  const end = Date.now() + ms;
  let last = Date.now();
  let longest = 0;
  while (Date.now() < end) {
    if (await page.evaluate(ringing, PEOPLE[speaker].name)) last = Date.now();
    longest = Math.max(longest, Date.now() - last);
    await sleep(100);
  }
  return longest;
}

/** A message of the media server's (protobuf) without the field at this path. */
function without(message, [field, ...deeper]) {
  const number = (value) => {
    const bytes = [];
    for (; value > 127; value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
    return Buffer.from([...bytes, value]);
  };
  const kept = [];
  for (let at = 0; at < message.length; ) {
    const start = at;
    const read = () => {
      let value = 0;
      for (let scale = 1; ; scale *= 128) {
        const byte = message[at++];
        value += (byte & 127) * scale;
        if (byte < 128) return value;
      }
    };
    const tag = read();
    const kind = tag % 8;
    if (kind === 2) {
      const length = read();
      const body = message.subarray(at, at + length);
      at += length;
      if (Math.floor(tag / 8) === field) {
        if (deeper.length > 0) {
          const inner = without(body, deeper);
          kept.push(number(tag), number(inner.length), inner);
        }
        continue;
      }
    } else if (kind === 0) read();
    else at += kind === 1 ? 8 : 4;
    kept.push(message.subarray(start, at));
  }
  return Buffer.concat(kept);
}
/** The same token, signed again, for nobody. */
function withoutName(token) {
  const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  return signJwt(SECRET, { ...claims, sub: undefined, jti: undefined });
}
/**
 * An app server and a media server that work together: the page is given a token with no name in it, and the media server's answer to
 * the join leaves the name out too. Between the page and the real media server, which takes only the real token.
 */
async function nameless(page) {
  let real = null;
  hostile = (who, answer) => {
    if (who !== "bob") return answer;
    real = answer.token;
    return { ...answer, token: withoutName(answer.token) };
  };
  const taken = {
    joins: 0,
    honest: false,
    /** Both servers do as they should again; a route on a page's sockets cannot be taken away. */
    stop: () => {
      taken.honest = true;
      hostile = (_who, answer) => answer;
    },
  };
  await page.routeWebSocket(new RegExp(`:${SIGNAL}/`), (socket) => {
    const media = new WebSocket(taken.honest ? socket.url() : socket.url().replace(/access_token=[^&]+/, `access_token=${real}`));
    media.binaryType = "arraybuffer";
    const waiting = [];
    socket.onMessage((message) => (media.readyState === WebSocket.OPEN ? media.send(message) : waiting.push(message)));
    media.onopen = () => waiting.splice(0).forEach((message) => media.send(message));
    media.onmessage = ({ data }) => {
      // SignalResponse.join (1), JoinResponse.participant (2), ParticipantInfo.identity (2)
      const bytes = Buffer.from(data);
      if (bytes[0] === 0x0a) taken.joins += 1;
      socket.send(taken.honest ? bytes : without(bytes, [1, 2, 2]));
    };
    media.onclose = () => void socket.close().catch(() => {});
    socket.onClose(() => media.close());
  });
  return taken;
}

try {
  const alice = await person("alice");
  const bob = await person("bob");
  const carol = await person("carol");
  await setUp(alice, "alice");
  await setUp(bob, "bob", alice);
  await enter(alice, "alice");
  const lacks = await bob.evaluate(() => {
    if (typeof RTCPeerConnection === "undefined") return "WebRTC";
    return typeof RTCRtpScriptTransform === "undefined" && !("createEncodedStreams" in RTCRtpSender.prototype) ? "a way for a page to encrypt the frames of a call" : null;
  });
  if (lacks) {
    note(`NOT PROVEN: a call in ${BOBS}. This build has not got ${lacks}, so what is checked is what bob is told`);
    await bob.goto(`${origin}/servers/${SERVER}/${LOUNGE}`);
    await press(bob, "Join the call");
    await until(bob, "bob is told that his browser cannot make these calls, and to use another", () => /cannot make end-to-end encrypted calls\. Update it, or use another browser/.test(document.querySelector(".voice-panel")?.textContent ?? ""), undefined, 30_000);
    check("no microphone was asked for", (await ask(bob, "microphones")).given === 0);
    check("he is not on the list of the call, and alice is", await eventually(() => inRoom().join() === PEOPLE.alice.id), JSON.stringify(inRoom()));
    await Promise.all(browsers.map((browser) => browser.close().catch(() => {})));
    await finish();
  }
  await enter(bob, "bob");
  await both(alice, bob, "in an encrypted call");
  // Each person's own ring, which their page measures at the microphone
  await hears(alice, "alice", "alice", "on her own meter");
  await hears(bob, "bob", "bob", "on his own meter");

  // ---- what a listener without a key is sent ----
  await carol.goto(`${origin}/?tools`);
  // Told of a hidden listener, the app throws them out. An operator who wants to listen keeps that from it, and so does the rest of this part
  const thrown = await ask(carol, "spy", mediaUrl, operatorToken(LOUNGE, "spy", { hidden: true })).catch(() => null);
  check("a hidden listener whom the app is told of is removed", thrown === null || (await eventually(async () => !(await ask(carol, "connected", thrown)))));
  webhookOn = false;
  const spy = await ask(carol, "spy", mediaUrl, operatorToken(LOUNGE, "spy", { hidden: true }));
  await sleep(8_000);
  const seen = await ask(carol, "frames", spy);
  const places = new Set(seen.map((frame) => frame.tail[1]));
  check("a hidden listener is sent the frames of both", new Set(seen.map((frame) => frame.from)).size === 2 && seen.length > 400, `${seen.length} frames`);
  check("every one of them ends as an encrypted frame does: twelve bytes of nonce, and one key's place", seen.every((frame) => frame.tail[0] === 12) && places.size === 1, JSON.stringify([...places]));
  check("no frame is sent twice, though both are silent half of the time", new Set(seen.map((frame) => frame.bytes)).size === seen.length);
  check("the frames of each are of one size", ["alice", "bob"].every((name) => new Set(seen.filter((frame) => frame.from === PEOPLE[name].id).map((frame) => frame.size)).size === 1), JSON.stringify([...new Set(seen.map((frame) => frame.size))]));

  // The same listener on a call that is not encrypted, or the checks above could be passing on nothing
  const speaker = await ask(carol, "plain", mediaUrl, operatorToken("control", "plain", { canPublish: true }));
  const control = await ask(carol, "spy", mediaUrl, operatorToken("control", "spy", { hidden: true }));
  await sleep(8_000);
  const clear = await ask(carol, "frames", control);
  check("control: the same listener hears an unencrypted call", (await ask(carol, "heard", control)).includes("plain"));
  check("control: and its frames do not end as encrypted ones do", clear.length > 100 && !clear.every((frame) => frame.tail[0] === 12), `${clear.length} frames`);
  await ask(carol, "close", speaker);
  await ask(carol, "close", control);

  // ---- a client that does not encrypt ----
  const legacy = await ask(carol, "join", null);
  check("a client that does not encrypt is refused at the join", legacy.status === 409 && legacy.code === "end_to_end_required" && !legacy.token, JSON.stringify(legacy));
  // Carol's device asks into the group. Alice lets her in from a second tab, on the text channel, with a commit: the call goes to a new key
  await ask(carol, "device");
  const desk = await alice.context().newPage();
  await desk.goto(origin);
  await letIn(desk, "carol");
  check("carol's device is let into the group while the call runs", await eventually(() => ask(carol, "device"), 60_000));
  await desk.close();
  await sleep(3_000);
  await ask(carol, "frames", spy);
  await both(alice, bob, "after a commit in the middle of the call");
  const later = await ask(carol, "frames", spy);
  check("and the frames carry another key's place", later.length > 0 && later.every((frame) => frame.tail[0] === 12 && !places.has(frame.tail[1])), JSON.stringify([...new Set(later.map((frame) => frame.tail[1]))]));

  const deviceId = await ask(carol, "deviceId");
  const joinCall = () => ask(carol, "join", { deviceId, voiceE2ee: 1 });
  const cheat = await joinCall();
  await ask(carol, "frames", spy);
  const plain = await ask(carol, "plain", cheat.url, cheat.token);
  await hearsNot(alice, "alice", "carol", "who publishes in the clear, with the webhook not arriving");
  const open = (await ask(carol, "frames", spy)).filter((frame) => frame.from === PEOPLE.carol.id);
  check("though the media server passes her unencrypted frames on", open.length > 200 && !open.every((frame) => frame.tail[0] === 12), `${open.length} frames`);
  await ask(carol, "close", plain);
  webhookOn = true;
  reports.length = 0;
  const again = await joinCall();
  const thrownOut = await ask(carol, "plain", again.url, again.token);
  check("with the webhook, whoever publishes in the clear is removed", await eventually(async () => !(await ask(carol, "connected", thrownOut))), JSON.stringify(reports.map((r) => [r.event, r.track?.encryption])));
  check("the media server says how a track is encrypted, and who connected on which device", reports.some((r) => r.event === "participant_joined" && r.participant?.sid && r.participant?.metadata === deviceId));

  // ---- two connections with one token, and a token that is kept ----
  await ask(carol, "leave");
  const first = await ask(carol, "keepKey");
  const ticket = await joinCall();
  reports.length = 0;
  await ask(carol, "stale", ticket.url, ticket.token, first.at);
  const second = await ask(carol, "stale", ticket.url, ticket.token, first.at);
  await eventually(() => reports.some((r) => r.event === "participant_left"));
  await sleep(1_500);
  check("the end of a first connection leaves the row that the next stands on", inRoom().includes(PEOPLE.carol.id) && (await ask(carol, "connected", second)), JSON.stringify(reports.map((r) => [r.event, r.participant?.disconnectReason])));
  await ask(carol, "close", second);
  check("the end of the last takes it away", await eventually(() => !inRoom().includes(PEOPLE.carol.id)));

  const keptTicket = await joinCall();
  await sleep(1_100);
  await ask(carol, "leave");
  webhookOn = false;
  const back = await ask(carol, "plain", keptTicket.url, keptTicket.token, false).then((at) => ask(carol, "connected", at), () => false);
  note(`the media server ${back ? "TAKES" : "refuses"} a token whose person left before they had connected with it (revoke_token_ts)`);
  webhookOn = true;
  if (back) {
    const { url, token } = keptTicket;
    const kept = await ask(carol, "plain", url, token, false).catch(() => null);
    check("with the webhook, whoever is not on the list is removed", kept === null || (await eventually(async () => !(await ask(carol, "connected", kept)))));
  }

  // The same for a person who is connected when they are removed
  webhookOn = false;
  const used = await joinCall();
  await ask(carol, "plain", used.url, used.token, false);
  await sleep(1_100);
  await ask(carol, "leave");
  await sleep(1_000);
  const reused = await ask(carol, "plain", used.url, used.token, false).catch(() => null);
  await sleep(1_000);
  const stayed = reused !== null && (await ask(carol, "connected", reused));
  note(`the media server ${stayed ? "TAKES" : "refuses"} the token of a person who was removed while connected (revoke_token_ts)`);
  if (stayed) await ask(carol, "close", reused);
  await sleep(1_000);
  webhookOn = true;

  // ---- mute, and what the packets show ----
  await press(bob, "Mute");
  await sleep(1_500);
  await ask(carol, "frames", spy);
  await hearsNot(alice, "alice", "bob", "who has muted himself", 5_000);
  check("a muted microphone sends nothing", (await ask(carol, "frames", spy)).every((frame) => frame.from !== PEOPLE.bob.id));
  await hearsNot(bob, "bob", "bob", "on his own meter while he is muted", 2_000);
  check("and the browser has let go of it", (await ask(bob, "microphones")).open === 0, JSON.stringify(await ask(bob, "microphones")));
  await press(bob, "Unmute");
  await both(alice, bob, "after a mute");
  await hears(bob, "bob", "bob", "on his own meter after a mute");

  if (process.env.VOICE_NO_PCAP) note("NOT PROVEN: the size of the packets on the wire (VOICE_NO_PCAP)");
  await ask(carol, "frames", spy);
  const passing = await wire(async () => {
    await sleep(5_000);
    // A tone that never pauses is made to, or one size would say nothing about silence
    if (BOBS !== "chrome") await ask(bob, "silent", true);
    await sleep(5_000);
  });
  const readable = await ask(carol, "frames", spy);
  for (const name of ["alice", "bob"]) {
    const first = new Map();
    for (const { from, bytes } of readable) if (from === PEOPLE[name].id) first.set(bytes.charCodeAt(0), (first.get(bytes.charCodeAt(0)) ?? 0) + 1);
    note(`the readable first byte of ${name}'s frames through speech and silence, and how many: ${JSON.stringify([...first])}`);
  }
  if (passing) {
    await sameSize(alice, "alice", passing);
    if (BOBS !== "chrome") await sameSize(bob, "bob", passing);
  }
  if (BOBS !== "chrome") {
    await hearsNot(alice, "alice", "bob", "while his open microphone gives silence", 3_000);
    await ask(bob, "silent", false);
    await both(alice, bob, "after a silence");
  }

  // ---- a recording of the call, played into it again ----
  await ask(carol, "frames", spy);
  await sleep(7_000);
  const length = await ask(carol, "record", spy, PEOPLE.alice.id);
  check("seven seconds of alice are recorded", length > 300, `${length} frames`);
  const aliceDevice = (await connections()).find((c) => c.identity === PEOPLE.alice.id)?.deviceId;
  const now = await ask(carol, "keepKey");
  const impostor = await ask(carol, "impostor", mediaUrl, operatorToken(LOUNGE, PEOPLE.alice.id, { canPublish: true }, { metadata: aliceDevice }), now.at, { userId: PEOPLE.alice.id, deviceId: aliceDevice });
  await until(alice, "alice's own connection gives way to one under her name", () => /joined from another window/.test(document.querySelector(".voice-footer")?.textContent ?? ""));
  // Somebody whose connection is newer than the recording: the same frames, which only the memory of having heard them can tell apart
  const newer = await joinCall();
  const newcomer = await ask(carol, "stale", newer.url, newer.token, now.at);
  await sleep(3_000);
  await ask(carol, "heard", newcomer);
  await ask(carol, "frames", spy);
  await ask(carol, "play");
  await hearsNot(bob, "bob", "alice", "in the recording, played into the call he heard it in");
  const replayed = (await ask(carol, "frames", spy)).filter((frame) => frame.from === PEOPLE.alice.id).length;
  check("the media server passed the recording on", replayed > length * 0.9, `${replayed} of ${length} frames`);
  check("control: a connection made after it was recorded does hear it, which is a known limit", (await ask(carol, "heard", newcomer)).includes(PEOPLE.alice.id));
  await ask(carol, "close", impostor);
  await ask(carol, "close", newcomer);
  await sleep(2_000);
  await press(alice, "Join the call");
  await both(alice, bob, "after the recording, with alice back");

  // ---- somebody is removed, and the media server keeps them on ----
  const old = await ask(carol, "keepKey");
  const place = await joinCall();
  const stale = await ask(carol, "stale", place.url, place.token, old.at);
  await hears(alice, "alice", "carol", "while she is a member");
  await sleep(4_000);
  const before = await ask(carol, "heard", stale);
  check("carol hears both while she is a member", ["alice", "bob"].every((name) => before.includes(PEOPLE[name].id)), JSON.stringify(before));
  await removeFromServer(PEOPLE.carol.id);
  await sleep(4_000);
  await ask(carol, "heard", stale);
  await ask(carol, "frames", spy);
  await hearsNot(alice, "alice", "carol", "after the removal, though she goes on sending with her old key", 12_000);
  const after = await ask(carol, "heard", stale);
  const passedOn = new Set((await ask(carol, "frames", spy)).map((frame) => frame.from));
  check("carol is still connected, and the media server passes everybody's frames on", (await ask(carol, "connected", stale)) && Object.values(PEOPLE).every(({ id }) => passedOn.has(id)), JSON.stringify([...passedOn]));
  check("and she hears nobody", after.length === 0, JSON.stringify(after));
  await both(alice, bob, "after the removal");
  await ask(carol, "close", stale);

  // ---- a release: calls from before are ended, encrypted ones run on ----
  webhookOn = false;
  const past = await ask(carol, "plain", mediaUrl, operatorToken(LOUNGE, "from-before", { canPublish: true }));
  check("somebody from before calls were encrypted is in the room", (await connections()).some((c) => c.identity === "from-before" && !c.deviceId));
  await inVoice(() => endUnencryptedCalls());
  const left = await connections();
  check("the start of the app ends their connection", !left.some((c) => c.identity === "from-before") && (await eventually(async () => !(await ask(carol, "connected", past)))));
  check("and leaves the encrypted ones", ["alice", "bob"].every((name) => left.some((c) => c.identity === PEOPLE[name].id && c.deviceId)), JSON.stringify(left));
  webhookOn = true;

  // ---- the media server goes away and comes back ----
  execFileSync("docker", ["restart", "-t", "1", CONTAINER], { stdio: "ignore" });
  check("the media server is back", await mediaUp());
  // The page's own tries come at 2, 4, 8, 16 and 20 seconds, after the library has given up its own. A ring left from before goes first
  await sleep(5_000);
  await both(alice, bob, "after the media server was away, with nobody pressing anything", 150_000);

  // ---- a long talk: nobody honest is taken for a recording ----
  webhookOn = false;
  const long = await ask(carol, "spy", mediaUrl, operatorToken(LOUNGE, "spy", { hidden: true }));
  const talked = [];
  let quietest = 0;
  const began = Date.now();
  // More than two minutes of sound beside the mutes. The pauses of a WAV file are 1.7 seconds, and the ring is slow by half of one
  for (let turn = 0; turn < 6; turn++) {
    await hears(alice, "alice", "bob", `in the long talk, turn ${turn + 1}`);
    quietest = Math.max(quietest, await longestGap(alice, "bob", 22_000));
    await press(bob, "Mute");
    await sleep(turn % 2 ? 12_000 : 2_500);
    await press(bob, "Unmute");
    talked.push(...(await ask(carol, "frames", long)).filter((frame) => frame.from === PEOPLE.bob.id));
  }
  await hears(alice, "alice", "bob", "at the end of the long talk");
  check(`bob is never lost for longer than a pause in ${Math.round((Date.now() - began) / 1000)} seconds with six mutes`, quietest < 3_000, `${quietest} ms`);
  const nonces = refusedAsPlayed(talked);
  check("and no frame of his is one that the replay check would refuse", nonces.refused === 0 && nonces.strange === 0 && nonces.frames > 5_000, JSON.stringify(nonces));
  note(`bob's frames in the long talk: ${JSON.stringify(nonces)}; longest gap in his ring ${quietest} ms`);

  // ---- the encryption of bob's sound cannot be set up ----
  if (BOBS !== "chrome") {
    const told = /could not be protected/;
    /** A page that nothing was done to, in the call: what follows starts from one that works. */
    const enterAgain = async () => {
      await enter(bob, "bob");
      await hears(alice, "alice", "bob", "when nothing is wrong");
    };
    const unprotected = async (what, prepare, asked) => {
      await press(bob, "Leave the call");
      await bob.goto(`${origin}/servers/${SERVER}/${LOUNGE}`);
      await prepare();
      await ask(carol, "frames", long);
      const packets = await wire(async () => {
        await press(bob, "Join the call");
        await until(bob, `bob is told that the call was not protected when ${what}`, (words) => new RegExp(words).test(document.querySelector(".voice-panel")?.textContent ?? ""), told.source, 30_000);
        await sleep(6_000);
      });
      const { given, open } = await ask(bob, "microphones");
      check(`his microphone was ${asked ? "opened, and is let go of" : "never asked for"}`, open === 0 && given > 0 === asked, JSON.stringify({ given, open }));
      const frames = await ask(carol, "frames", long);
      check("the listener with no key gets not one frame of his, and alice's as before", frames.every((frame) => frame.from !== PEOPLE.bob.id) && frames.length > 200, `${frames.length} frames`);
      if (packets) {
        const others = (await ask(alice, "outgoing")).ssrc;
        const his = packets.filter((packet) => packet.ssrc !== others);
        check("and not one packet of sound but alice's reached the media server", his.length === 0 && packets.length > 200, `${his.length} of ${packets.length}`);
      }
      check("he is not on the list of the call", await eventually(() => !inRoom().includes(PEOPLE.bob.id)));
    };
    await unprotected("the browser fails to make the transform of a sender", () => ask(bob, "sabotage", "transform"), true);
    await enterAgain();
    await unprotected("the browser gives itself out for Chrome", () => ask(bob, "sabotage", "chrome"), true);
    await enterAgain();

    // A token with no name, and an honest media server: it lets nobody in with one
    hostile = (who, answer) => (who === "bob" ? { ...answer, token: withoutName(answer.token) } : answer);
    await press(bob, "Leave the call");
    await bob.goto(`${origin}/servers/${SERVER}/${LOUNGE}`);
    await press(bob, "Join the call");
    await until(bob, "with a token that has no name, the real media server lets bob in to nothing", () => /Could not reach the voice server|could not be protected/.test(document.querySelector(".voice-panel")?.textContent ?? ""), undefined, 60_000);
    check("and no microphone was asked for", (await ask(bob, "microphones")).given === 0);
    hostile = (_who, answer) => answer;
    await enterAgain();
    let taken = null;
    const under = async () => {
      taken = await nameless(bob);
      // A page takes up a route on its sockets when it loads
      await bob.reload();
    };
    await unprotected("neither the token nor the media server has a name for him", under, false);
    check("control: he was let in under no name", taken.joins > 0, JSON.stringify(taken));

    // The library alone, without the page's own look at the name: the first finding as it was made
    await bob.goto(`${origin}/?tools`);
    check("bob's device is still in the group", await eventually(() => ask(bob, "device")));
    const held = await ask(bob, "keepKey");
    const seat = await ask(bob, "join", { deviceId: await ask(bob, "deviceId"), voiceE2ee: 1 });
    const before = taken.joins;
    await ask(carol, "frames", long);
    const refusal = await ask(bob, "stale", seat.url, seat.token, held.at).then(() => "it went on", (error) => error.message);
    await sleep(4_000);
    check("the library alone refuses to publish for him too", refusal !== "it went on" && (await ask(bob, "refused")) && taken.joins > before, refusal);
    check("and nothing of his is sent", (await ask(carol, "frames", long)).every((frame) => frame.from !== PEOPLE.bob.id));
    await ask(bob, "leave");
    taken.stop();
  }

  // ---- bob is removed, and keeps on with the key he has ----
  await bob.goto("about:blank");
  await bob.goto(`${origin}/?tools`);
  check("bob's device opens again", await eventually(() => ask(bob, "device")));
  const last = await ask(bob, "keepKey");
  const chair = await ask(bob, "join", { deviceId: await ask(bob, "deviceId"), voiceE2ee: 1 });
  const kept = await ask(bob, "stale", chair.url, chair.token, last.at);
  await hears(alice, "alice", "bob", "while he is a member, with a client that keeps its key");
  check("and he hears her", await eventually(async () => (await ask(bob, "heard", kept)).includes(PEOPLE.alice.id)));
  await removeFromServer(PEOPLE.bob.id);
  await sleep(4_000);
  await ask(bob, "heard", kept);
  await ask(carol, "frames", long);
  await hearsNot(alice, "alice", "bob", "after his removal, though he goes on sending", 12_000);
  const afterwards = await ask(bob, "heard", kept);
  const stillSent = new Set((await ask(carol, "frames", long)).map((frame) => frame.from));
  check("bob is still connected, and the media server passes both on", (await ask(bob, "connected", kept)) && ["alice", "bob"].every((name) => stillSent.has(PEOPLE[name].id)), JSON.stringify([...stillSent]));
  check("and he hears nobody", afterwards.length === 0, JSON.stringify(afterwards));
} catch (error) {
  console.log("run stopped:", error);
  failures += 1;
} finally {
  await Promise.all(browsers.map((browser) => browser.close().catch(() => {})));
}
await finish();
