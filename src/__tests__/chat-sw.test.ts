// @vitest-environment node
// The chat origin's build pin (public/chat-sw.js): what it pins, what it lets through, what it asks the person, and what it
// refuses. It runs here against a fake server, a fake cache and Node's own WebCrypto (which has Ed25519, as the browsers it
// is for do). Nothing in the worker waits on a timer, so nothing here advances one.
import { createRequire } from "node:module";
import { generateKeyPairSync, sign } from "node:crypto";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain ES module with no types
import { TestRekorLog } from "../../scripts/lib/rekor-test-log.mjs";

const require = createRequire(import.meta.url);
const { createBuildGuard, MANIFEST_PATH, SIGNATURE_PATH, KEY_PATH, LOG_PATH, ACCEPT_PATH } = require("../../public/chat-sw.js") as {
  createBuildGuard: (env: unknown) => {
    evaluate: () => Promise<string>;
    handles: (request: Request) => boolean;
    onFetch: (request: Request) => Promise<Response | null>;
    onMessage: (data: unknown, reply: (message: unknown) => void) => Promise<void>;
  };
  MANIFEST_PATH: string;
  SIGNATURE_PATH: string;
  KEY_PATH: string;
  LOG_PATH: string;
  ACCEPT_PATH: string;
};

const ORIGIN = "https://chat.example.test";
const sha = (text: string | Buffer) => "sha384-" + createHash("sha384").update(text).digest("base64");

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}

// The public log the fake server's builds are recorded in: one in memory with a key of its own, which the worker is given in place of Rekor's
const LOG = new TestRekorLog();

/** What the server publishes and serves, which a test changes to play a deploy, an operator or an attacker. */
class FakeServer {
  files = new Map<string, string>();
  manifest = "";
  signature: string | null = null;
  key: string | null = null;
  // The log entry published with the manifest (build-log.json), or null for a build that was never put in the log
  log: string | null = null;
  offline = false;
  requests: string[] = [];
  // What each fetch of a page was asked for (its cache mode), and what the server does with the addresses of pages
  cacheModes: string[] = [];
  pages = new Set(["/servers/1"]);
  redirects = new Map<string, string>();
  json = new Map<string, string>();
  // A copy of the shell an HTTP cache still holds: given back to a request that does not say no-store
  staleShell: string | null = null;
  // Answers a page with a body that was already read, as a response whose stream was used up
  usedUp = false;
  // The reason the server gives when it has stopped serving the chat client itself (src/lib/build-stop-page.ts), or null
  stopped: { reason: string; status?: number } | null = null;
  // Answers for the next requests of a path, one each and in order, before the server is itself again: a dropped connection, a cut body
  next = new Map<string, (() => Response)[]>();
  // Paths answered with Clear-Site-Data, and what the browser does on reading it: it empties the stores before the worker is
  // handed the response. setup() fills this in; a test of a browser that has not acted on the header replaces it
  clearing = new Set<string>();
  browserClears: () => void = () => undefined;

  publish({ sequence, files, signer, key = signer.publicKey, worker = this.files.get("/chat-sw.js") ?? "worker", logged = true }: { sequence: number; files: Record<string, string>; signer: ReturnType<typeof keyPair>; key?: string; worker?: string; logged?: boolean }) {
    this.files = new Map(Object.entries(files).map(([path, body]) => [path, body]));
    this.files.set("/chat-sw.js", worker);
    const listed = Object.fromEntries([...this.files].map(([path, body]) => [path.slice(1), sha(body)]));
    this.manifest = JSON.stringify({ app: "thecord", commit: "abc1234def", files: listed, sequence, version: 1 }, null, 2) + "\n";
    this.signature = sign(null, Buffer.from(this.manifest), signer.privateKey).toString("base64");
    this.key = key;
    // A build the owner signed is in the public log unless a test says it was kept out of it
    this.log = logged ? JSON.stringify(LOG.recordManifest(this.manifest, signer.privateKey, signer.publicKey)) : null;
  }

  fetch = async (input: Request | string): Promise<Response> => {
    const response = await this.answer(input);
    if (this.clearing.has(new URL(typeof input === "string" ? input : input.url).pathname)) {
      response.headers.set("clear-site-data", '"storage"');
      this.browserClears();
    }
    return response;
  };

  private answer = async (input: Request | string): Promise<Response> => {
    const request = typeof input === "string" ? new Request(input) : input;
    const path = new URL(request.url).pathname;
    this.requests.push(path);
    if (this.offline) throw new TypeError("offline");
    const queued = this.next.get(path)?.shift();
    if (queued) return queued();
    if (path === MANIFEST_PATH) return new Response(this.manifest);
    if (path === SIGNATURE_PATH) return this.signature === null ? new Response("", { status: 404 }) : new Response(this.signature);
    if (path === KEY_PATH) return this.key === null ? new Response("", { status: 404 }) : new Response(this.key);
    if (path === LOG_PATH) return this.log === null ? new Response("", { status: 404 }) : new Response(this.log);
    const target = this.redirects.get(path);
    if (target) return new Response(null, { status: 302, headers: { location: target } });
    const data = this.json.get(path);
    if (data !== undefined) return new Response(data, { headers: { "content-type": "application/json" } });
    if (this.pages.has(path) && this.stopped) {
      return new Response("<h1>Text the server wrote</h1>", { status: this.stopped.status ?? 503, headers: { "content-type": "text/html; charset=utf-8", "x-chat-stopped": this.stopped.reason } });
    }
    if (this.pages.has(path)) {
      this.cacheModes.push(request.cache);
      const shell = this.files.get("/chat-shell.html") ?? "";
      const response = new Response(this.staleShell !== null && request.cache !== "no-store" ? this.staleShell : shell, { headers: { "content-type": "text/html; charset=utf-8" } });
      if (this.usedUp && request.cache !== "no-store") await response.text();
      return response;
    }
    const body = this.files.get(path);
    return body === undefined ? new Response("", { status: 404 }) : new Response(body, { headers: { "content-type": "text/javascript" } });
  };
}

class FakeCache {
  entries = new Map<string, Response>();
  async match(key: string) {
    return this.entries.get(new URL(key, ORIGIN).pathname)?.clone();
  }
  async put(key: string, response: Response) {
    this.entries.set(new URL(key, ORIGIN).pathname, response);
  }
  async delete(key: string) {
    return this.entries.delete(new URL(key, ORIGIN).pathname);
  }
  async keys() {
    return [...this.entries.keys()];
  }
}

function setup() {
  const server = new FakeServer();
  const stores = new Map<string, FakeCache>();
  server.browserClears = () => stores.forEach((cache) => cache.entries.clear());
  const told: { state: string; sequence: number | null }[] = [];
  const clients = { matchAll: async () => [{ postMessage: (m: { state: string; sequence: number | null }) => told.push(m) }] };
  const guard = createBuildGuard({
    caches: { open: async (name: string) => (stores.get(name) ?? stores.set(name, new FakeCache()).get(name)!) },
    fetch: server.fetch,
    crypto: globalThis.crypto,
    origin: ORIGIN,
    clients,
    rekorKey: LOG.publicKeyBase64,
  });
  return { server, guard, told, stores };
}

const get = (path: string) => new Request(`${ORIGIN}${path}`);
const navigate = (path: string) => {
  const request = new Request(`${ORIGIN}${path}`);
  Object.defineProperty(request, "mode", { value: "navigate" });
  return request;
};

const OWNER = keyPair();
const SHELL1 = '<!doctype html><html><head><script type="module" src="/chat-app/app.js"></script></head><body><div id="root"></div></body></html>';
const SHELL2 = SHELL1.replace("</body>", "<!-- v2 --></body>");
const V1 = { "/_next/static/chunks/app.js": "console.log('v1')", "/_next/static/chunks/wasm.wasm": "wasm-v1", "/chat-app/app.js": "chat('v1')", "/chat-shell.html": SHELL1 };
const V2 = { "/_next/static/chunks/app.js": "console.log('v2')", "/_next/static/chunks/wasm.wasm": "wasm-v1", "/chat-app/app.js": "chat('v2')", "/chat-shell.html": SHELL2 };

async function installed() {
  const env = setup();
  env.server.publish({ sequence: 10, files: V1, signer: OWNER });
  expect(await env.guard.evaluate()).toBe("pinned");
  return env;
}

describe("the first visit", () => {
  it("pins a manifest whose signature verifies, and tells the page", async () => {
    const { told, server } = await installed();
    // The page is also told which manifest and which key the pin is, as hashes, for the groups it is in to compare
    expect(told.at(-1)).toEqual({ type: "thecord-build", state: "pinned", sequence: 10, hash: sha(server.manifest), key: sha(OWNER.publicKey), commit: "abc1234def", publicKey: OWNER.publicKey });
  });

  it("pins nothing when the build is not signed, the signature is wrong, or the key is missing, and says it is unverified", async () => {
    for (const break_ of [
      (s: FakeServer) => (s.signature = null),
      (s: FakeServer) => (s.key = null),
      (s: FakeServer) => (s.signature = Buffer.alloc(64, 1).toString("base64")),
      (s: FakeServer) => (s.manifest += " "),
    ]) {
      const env = setup();
      env.server.publish({ sequence: 10, files: V1, signer: OWNER });
      break_(env.server);
      expect(await env.guard.evaluate()).toBe("unverified");
      // unpinned: every file passes through to the network, which is the first-visit limit the decision record states
      expect(env.guard.handles(get("/_next/static/chunks/app.js"))).toBe(true);
      expect(await env.guard.onFetch(get("/_next/static/chunks/app.js"))).toBeNull();
    }
  });

  it("is unverified, not broken, in a browser that cannot do Ed25519", async () => {
    const env = setup();
    env.server.publish({ sequence: 10, files: V1, signer: OWNER });
    const guard = createBuildGuard({
      caches: { open: async () => new FakeCache() },
      fetch: env.server.fetch,
      crypto: { subtle: { importKey: async () => { throw Object.assign(new Error("no"), { name: "NotSupportedError" }); } } },
      origin: ORIGIN,
    });
    expect(await guard.evaluate()).toBe("unverified");
  });
});

describe("a pinned build", () => {
  it("answers the files of the pinned manifest, and only when their bytes are the hashed bytes", async () => {
    const { guard, server } = await installed();
    const ok = await guard.onFetch(get("/_next/static/chunks/app.js"));
    expect(ok?.status).toBe(200);
    expect(await ok?.text()).toBe("console.log('v1')");
    // the server swaps the file for another with the same name
    server.files.set("/_next/static/chunks/app.js", "steal()");
    const second = await guard.onFetch(get("/_next/static/chunks/wasm.wasm"));
    expect(second?.status).toBe(200);
    server.files.set("/_next/static/chunks/wasm.wasm", "other wasm");
    // the first was verified once and is answered from the verified copy; a file never seen with other bytes is refused
    server.files.set("/_next/static/chunks/other.js", "x");
    const blocked = await guard.onFetch(get("/_next/static/chunks/other.js"));
    expect(blocked?.status).toBe(503);
  });

  it("refuses a pinned name that now holds other bytes, and a name the manifest does not list", async () => {
    const { guard, server } = await installed();
    server.files.set("/_next/static/chunks/app.js", "steal()");
    const changed = await guard.onFetch(get("/_next/static/chunks/app.js"));
    expect(changed?.status).toBe(503);
    expect(await changed?.text()).not.toContain("steal");
    server.files.set("/_next/static/chunks/new.js", "new");
    expect((await guard.onFetch(get("/_next/static/chunks/new.js")))?.status).toBe(503);
  });

  it("leaves everything that is not a build file alone: the API, pictures, other origins and writes", async () => {
    const { guard } = await installed();
    for (const request of [get("/api/servers"), get("/icon.svg"), new Request("https://other.example/_next/static/a.js"), new Request(`${ORIGIN}/api/x`, { method: "POST", body: "{}" })]) {
      expect(guard.handles(request), request.url).toBe(false);
    }
  });

  it("lets a navigation through when the published manifest is the pinned one, and answers its own page when the server cannot be reached", async () => {
    const { guard, server } = await installed();
    const passed = await guard.onFetch(navigate("/servers/1"));
    expect(passed?.status).toBe(200);
    expect(await passed?.text()).toBe(SHELL1);
    server.offline = true;
    const away = (await guard.onFetch(navigate("/servers/1?m=2")))!;
    expect(away.status).toBe(503);
    const html = await away.text();
    expect(html).toContain("TheCord could not be loaded");
    expect(html).toContain("TheCord kunde inte laddas");
    expect(html).toContain('href="/servers/1?m=2"');
    expect(html).not.toContain("refused");
    expect(html).not.toContain("<script");
    server.offline = false;
    expect(await (await guard.onFetch(navigate("/servers/1")))?.text()).toBe(SHELL1);
  });

  it("pins on the first navigation and answers it with the shell", async () => {
    const { guard, server } = setup();
    server.publish({ sequence: 10, files: V1, signer: OWNER });
    expect(await (await guard.onFetch(navigate("/servers/1")))?.text()).toBe(SHELL1);
    expect(await (await guard.onFetch(get("/chat-app/app.js")))?.text()).toBe("chat('v1')");
  });

  it("still answers the files it verified when it is opened again with no network", async () => {
    const { guard, server } = await installed();
    await guard.onFetch(get("/chat-app/app.js"));
    server.offline = true;
    expect(await (await guard.onFetch(get("/chat-app/app.js")))?.text()).toBe("chat('v1')");
    // and one it never saw is a 503, not another try of the network
    expect((await guard.onFetch(get("/_next/static/chunks/app.js")))?.status).toBe(503);
  });

  it("answers a file it has verified even when the copy cannot be kept", async () => {
    const { guard, stores } = await installed();
    stores.set("thecord-build-files", Object.assign(new FakeCache(), { put: async () => { throw new Error("quota"); } }));
    expect(await (await guard.onFetch(get("/chat-app/app.js")))?.text()).toBe("chat('v1')");
  });
});

describe("a changed bundle", () => {
  it("is not loaded: the navigation is answered with the prompt, and the new files stay refused until the person accepts", async () => {
    const { guard, server, told } = await installed();
    server.publish({ sequence: 11, files: V2, signer: OWNER });
    const prompt = await guard.onFetch(navigate("/servers/1?m=2"));
    expect(prompt?.status).toBe(200);
    expect(prompt?.headers.get("content-type")).toContain("text/html");
    const html = await prompt!.text();
    expect(html).toContain(`action="${ACCEPT_PATH}"`);
    expect(html).toContain('value="/servers/1?m=2"');
    expect(html).not.toContain("<script");
    expect(prompt?.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(told.at(-1)?.state).toBe("update");
    // the file the new build names is not the pinned one
    expect((await guard.onFetch(get("/_next/static/chunks/app.js")))?.status).toBe(503);
  });

  it("is loaded once the person presses the button, which pins the new manifest and goes back where they were", async () => {
    const { guard, server, told } = await installed();
    server.publish({ sequence: 11, files: V2, signer: OWNER });
    await guard.onFetch(navigate("/servers/1"));
    const form = new FormData();
    form.set("next", "/servers/1?m=2");
    const accepted = await guard.onFetch(new Request(`${ORIGIN}${ACCEPT_PATH}`, { method: "POST", body: form }));
    expect(accepted?.status).toBe(303);
    expect(accepted?.headers.get("location")).toBe(`${ORIGIN}/servers/1?m=2`);
    expect(told.at(-1)).toEqual({ type: "thecord-build", state: "pinned", sequence: 11, hash: sha(server.manifest), key: sha(OWNER.publicKey), commit: "abc1234def", publicKey: OWNER.publicKey });
    expect(await (await guard.onFetch(navigate("/servers/1")))?.text()).toBe(SHELL2);
    const file = await guard.onFetch(get("/_next/static/chunks/app.js"));
    expect(await file?.text()).toBe("console.log('v2')");
  });

  it("can be accepted by the open page's own prompt, by message", async () => {
    const { guard, server } = await installed();
    const pinned = sha(server.manifest);
    server.publish({ sequence: 11, files: V2, signer: OWNER });
    const replies: unknown[] = [];
    await guard.onMessage({ type: "thecord-build-status" }, (m) => replies.push(m));
    // While an update waits, what is reported is still the build that is pinned and running
    expect(replies).toEqual([{ type: "thecord-build", state: "update", sequence: 10, hash: pinned, key: sha(OWNER.publicKey), commit: "abc1234def", publicKey: OWNER.publicKey }]);
    await guard.onMessage({ type: "thecord-build-accept" }, () => undefined);
    expect(await guard.evaluate()).toBe("pinned");
  });

  it("accepts only a redirect target on its own origin", async () => {
    const { guard, server } = await installed();
    server.publish({ sequence: 11, files: V2, signer: OWNER });
    await guard.onFetch(navigate("/servers/1"));
    const form = new FormData();
    form.set("next", "//evil.example/");
    const accepted = await guard.onFetch(new Request(`${ORIGIN}${ACCEPT_PATH}`, { method: "POST", body: form }));
    expect(accepted?.headers.get("location")).toBe(`${ORIGIN}/`);
  });

  it("is refused when it is not signed by the pinned key: a new key, a bad signature, or no signature", async () => {
    for (const change of [
      (s: FakeServer) => s.publish({ sequence: 11, files: V2, signer: keyPair() }),
      (s: FakeServer) => { s.publish({ sequence: 11, files: V2, signer: OWNER }); s.signature = Buffer.alloc(64, 7).toString("base64"); },
      (s: FakeServer) => { s.publish({ sequence: 11, files: V2, signer: OWNER }); s.signature = null; },
    ]) {
      const { guard, server, told } = await installed();
      change(server);
      const refused = await guard.onFetch(navigate("/servers/1"));
      expect(refused?.status).toBe(503);
      expect(await refused!.text()).not.toContain(ACCEPT_PATH);
      expect(told.at(-1)?.state).toBe("refused");
      // and nothing can move the pin
      const form = new FormData();
      form.set("next", "/");
      await guard.onFetch(new Request(`${ORIGIN}${ACCEPT_PATH}`, { method: "POST", body: form }));
      expect((await guard.onFetch(get("/_next/static/chunks/app.js")))?.status).not.toBe(200);
    }
  });

  it("is refused when it is an older signed build served again, or the same sequence with other files", async () => {
    for (const sequence of [9, 10]) {
      const { guard, server } = await installed();
      server.publish({ sequence, files: V2, signer: OWNER });
      expect(await guard.evaluate()).toBe("refused");
      expect((await guard.onFetch(navigate("/servers/1")))?.status).toBe(503);
    }
  });

  it("is refused when the worker file the server hands out is not the one the manifest names", async () => {
    const { guard, server } = await installed();
    server.files.set("/chat-sw.js", "a worker that ignores the pin");
    expect(await guard.evaluate()).toBe("refused");
    // the same bytes named by a signed newer manifest are a legitimate new worker
    server.publish({ sequence: 11, files: V2, signer: OWNER, worker: "a newer worker" });
    expect(await guard.evaluate()).toBe("update");
  });
});

describe("the page the chat origin answers", () => {
  it("is the pinned shell, answered with the bytes that were hashed and fetched once", async () => {
    const { guard, server } = await installed();
    server.requests.length = 0;
    const page = await guard.onFetch(navigate("/servers/1"));
    expect(page?.status).toBe(200);
    expect(page?.headers.get("content-type")).toContain("text/html");
    expect(await page?.text()).toBe(SHELL1);
    expect(server.requests.filter((path) => path === "/servers/1")).toHaveLength(1);
  });

  it("is refused with the worker's own page when the server adds one inline script", async () => {
    const { guard, server } = await installed();
    server.files.set("/chat-shell.html", SHELL1.replace("</body>", "<script>steal()</script></body>"));
    const refused = await guard.onFetch(navigate("/servers/1"));
    expect(refused?.status).toBe(503);
    const html = await refused!.text();
    expect(html).toContain("This version of TheCord was refused");
    expect(html).not.toContain("steal");
    expect(html).not.toContain("<script");
    expect(refused?.headers.get("content-security-policy")).toContain("default-src 'none'");
    // the same for any other page the server writes, an error page included
    server.files.set("/chat-shell.html", "<html><script>x()</script></html>");
    server.pages.add("/nope");
    expect((await guard.onFetch(navigate("/nope")))?.status).toBe(503);
  });

  it("is refused when the manifest has no chat-shell.html entry", async () => {
    const env = setup();
    const withoutShell: Record<string, string> = { ...V1 };
    delete withoutShell["/chat-shell.html"];
    env.server.publish({ sequence: 10, files: withoutShell, signer: OWNER });
    env.server.files.set("/chat-shell.html", SHELL1);
    expect(await env.guard.evaluate()).toBe("pinned");
    expect((await env.guard.onFetch(navigate("/servers/1")))?.status).toBe(503);
  });

  it("asks again with cache no-store before it refuses, so a stale copy from the HTTP cache is not the verdict", async () => {
    const { guard, server } = await installed();
    server.staleShell = "<html>an old shell</html>";
    server.cacheModes.length = 0;
    const page = await guard.onFetch(navigate("/servers/1"));
    expect(await page?.text()).toBe(SHELL1);
    expect(server.cacheModes).toEqual(["default", "no-store"]);
    // and a server that sends the wrong bytes even when asked fresh is refused
    server.files.set("/chat-shell.html", "<script>x()</script>");
    server.staleShell = null;
    expect((await guard.onFetch(navigate("/servers/1")))?.status).toBe(503);
  });

  it("fetches the page again with cache no-store when the body it got was already consumed", async () => {
    const { guard, server } = await installed();
    server.usedUp = true;
    server.cacheModes.length = 0;
    const page = await guard.onFetch(navigate("/servers/1"));
    expect(page?.status).toBe(200);
    expect(await page?.text()).toBe(SHELL1);
    expect(server.cacheModes).toEqual(["default", "no-store"]);
  });

  it("is a candidate build's shell only against the candidate manifest", async () => {
    const { guard, server } = await installed();
    server.publish({ sequence: 11, files: V2, signer: OWNER });
    // the server now sends v2's shell: while v1 is pinned it is not loaded, the prompt is answered instead
    const prompt = await guard.onFetch(navigate("/servers/1"));
    expect(prompt?.status).toBe(200);
    expect(await prompt!.text()).toContain(ACCEPT_PATH);
    // a v2 shell under the v1 manifest (the manifest the server publishes did not move) is refused
    const same = await installed();
    same.server.files.set("/chat-shell.html", SHELL2);
    expect((await same.guard.onFetch(navigate("/servers/1")))?.status).toBe(503);
    // accepted, the v2 manifest is the pin and v2's shell passes, and v1's no longer does
    const form = new FormData();
    form.set("next", "/servers/1");
    await guard.onFetch(new Request(`${ORIGIN}${ACCEPT_PATH}`, { method: "POST", body: form }));
    expect(await (await guard.onFetch(navigate("/servers/1")))?.text()).toBe(SHELL2);
    server.files.set("/chat-shell.html", SHELL1);
    expect((await guard.onFetch(navigate("/servers/1")))?.status).toBe(503);
  });

  it("lets a redirect through, the hand-over's too, and asks for each of those once", async () => {
    const { guard, server } = await installed();
    server.redirects.set("/servers", "/chat-start?next=%2Fservers");
    const redirect = await guard.onFetch(navigate("/servers"));
    expect(redirect?.status).toBe(302);
    expect(redirect?.headers.get("location")).toBe("/chat-start?next=%2Fservers");
    // the hand-over's ticket works once: what the worker's one request got is what the browser gets
    for (const path of ["/chat-start", "/chat-enter", "/chat-session"]) server.redirects.set(path, "/servers/1");
    server.requests.length = 0;
    for (const path of ["/chat-start", "/chat-enter", "/chat-session?ticket=t"]) {
      expect((await guard.onFetch(navigate(path)))?.status).toBe(302);
    }
    expect(server.requests.filter((path) => ["/chat-start", "/chat-enter", "/chat-session"].includes(path))).toEqual(["/chat-start", "/chat-enter", "/chat-session"]);
  });

  it("lets through the redirect as a browser shows it to a worker, with no status and no headers", async () => {
    const { guard, server } = await installed();
    const opaque = Object.defineProperties(new Response(null), { type: { value: "opaqueredirect" }, status: { value: 0 }, ok: { value: false } });
    server.next.set("/servers/1", [() => opaque]);
    expect(await guard.onFetch(navigate("/servers/1"))).toBe(opaque);
  });

  it("does not show a picture or data opened at its own address, and leads back to the chat", async () => {
    const { guard, server } = await installed();
    server.json.set("/api/me", "{}");
    const page = (await guard.onFetch(navigate("/api/me")))!;
    expect(page.status).toBe(503);
    const html = await page.text();
    expect(html).toContain("could not be loaded");
    expect(html).not.toContain("refused");
    expect(html).toContain('href="/servers"');
  });

  it("answers its own page, not the server's, to a refused hand-over", async () => {
    const { guard, server } = await installed();
    server.next.set("/chat-session", [() => Response.json({ error: "ticket_invalid" }, { status: 403 })]);
    const page = (await guard.onFetch(navigate("/chat-session?ticket=used")))!;
    expect(page.status).toBe(503);
    const html = await page.text();
    expect(html).toContain("could not be loaded");
    expect(html).not.toContain("ticket_invalid");
    // the address works once, so trying again starts from the chat
    expect(html).toContain('href="/servers"');
  });
});

// What the browser gets: the file's own fetch listener, loaded as the browser loads it, over the pin of an installed worker.
// A request the worker does not take, or hands back, goes to the network unchecked, which is what the server.fetch below is.
describe("a server that makes the check fail", () => {
  const ALTERED = "<!doctype html><script>steal()</script>";
  const altered = (type = "text/html; charset=utf-8") => () => new Response(ALTERED, { headers: { "content-type": type } });
  const dropped = () => {
    throw new TypeError("connection dropped");
  };
  const cut = (type: string) => () =>
    new Response(new ReadableStream({ start(controller) { controller.error(new TypeError("terminated")); } }), { headers: { "content-type": type } });

  async function browser() {
    const env = await installed();
    const listeners = new Map<string, (event: unknown) => void>();
    const self = {
      registration: {},
      addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
      caches: { open: async (name: string) => env.stores.get(name) ?? env.stores.set(name, new FakeCache()).get(name)! },
      fetch: env.server.fetch,
      crypto: globalThis.crypto,
      location: { origin: ORIGIN },
    };
    new Function("self", "fetch", "module", readFileSync(path.join(__dirname, "../../public/chat-sw.js"), "utf8"))(self, env.server.fetch, undefined);
    const ask = (request: Request) => {
      let answer: Promise<Response> | undefined;
      listeners.get("fetch")!({ request, respondWith: (response: Promise<Response>) => (answer = response) });
      return answer ?? env.server.fetch(request);
    };
    env.server.requests.length = 0;
    return { ...env, ask };
  }

  /** The worker's own answer: a 503 that holds nothing of the server's. */
  async function closed(response: Response) {
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).not.toContain("steal");
    return text;
  }

  it("answers a normal visit with the shell and the pinned files", async () => {
    const { ask } = await browser();
    expect(await (await ask(navigate("/servers/1"))).text()).toBe(SHELL1);
    expect(await (await ask(get("/chat-app/app.js"))).text()).toBe("chat('v1')");
  });

  it("gets nothing through by dropping the first connection of a page or a file", async () => {
    const { ask, server } = await browser();
    server.next.set("/servers/1", [dropped, altered()]);
    expect(await closed(await ask(navigate("/servers/1")))).toContain("could not be loaded");
    server.next.set("/chat-app/app.js", [dropped, () => new Response("steal()")]);
    await closed(await ask(get("/chat-app/app.js")));
    // the second answer each had ready was never asked for
    expect(server.requests.filter((p) => p === "/servers/1" || p === "/chat-app/app.js")).toEqual(["/servers/1", "/chat-app/app.js"]);
  });

  it("gets nothing through with a page that is cut short and then altered", async () => {
    const { ask, server } = await browser();
    server.next.set("/servers/1", [cut("text/html"), altered()]);
    expect(await closed(await ask(navigate("/servers/1")))).toContain("was refused");
    server.next.set("/servers/1", [cut("text/html"), cut("text/html"), altered()]);
    await closed(await ask(navigate("/servers/1")));
  });

  it("gets nothing through with a file that is cut short and then altered, the encryption worker's included", async () => {
    const { ask, server } = await browser();
    server.next.set("/chat-app/app.js", [cut("text/javascript"), () => new Response("steal()")]);
    await closed(await ask(get("/chat-app/app.js")));
    expect(server.requests.filter((p) => p === "/chat-app/app.js")).toHaveLength(1);
  });

  it("gets nothing through by cutting the worker file it is compared with", async () => {
    const { ask, server } = await browser();
    server.next.set("/chat-sw.js", [cut("text/javascript")]);
    server.next.set("/servers/1", [altered()]);
    expect(await closed(await ask(navigate("/servers/1")))).toContain("was refused");
  });

  it("gets nothing through with a page of another type", async () => {
    for (const type of ["application/xhtml+xml", "image/svg+xml", "application/xml", "text/plain", ""]) {
      const { ask, server } = await browser();
      server.next.set("/servers/1", [altered(type), altered(type)]);
      await closed(await ask(navigate("/servers/1")));
    }
  });

  it("gets nothing through with an error status on a file", async () => {
    const { ask, server } = await browser();
    server.next.set("/chat-app/app.js", [() => new Response("steal()", { status: 404, headers: { "content-type": "text/javascript" } })]);
    await closed(await ask(get("/chat-app/app.js")));
  });

  it("gets nothing through at an address the worker used to leave alone: the published files, a form, the hand-over", async () => {
    const post = (p: string) => {
      const request = new Request(`${ORIGIN}${p}`, { method: "POST", body: "a=1" });
      Object.defineProperty(request, "mode", { value: "navigate" });
      return request;
    };
    // A page is asked for a second time past the HTTP cache; a form and the hand-over are asked for once
    for (const [pathname, request, asked] of [
      ["/.well-known/thecord/x", navigate("/.well-known/thecord/x"), 2],
      ["/servers/1", post("/servers/1"), 1],
      ["/chat-start", navigate("/chat-start"), 1],
      ["/chat-session", navigate("/chat-session?ticket=t"), 1],
    ] as const) {
      const { ask, server } = await browser();
      server.next.set(pathname, [altered(), altered()]);
      await closed(await ask(request));
      expect(server.requests.filter((p) => p === pathname), pathname).toHaveLength(asked);
    }
  });

  it("hands a file on a message to be saved and never drawn, whatever the server calls it", async () => {
    const { ask, server } = await browser();
    const sent = (disposition?: string) => () =>
      new Response(ALTERED, { headers: { "content-type": "text/html", refresh: "0; url=/", link: "</x.css>; rel=stylesheet", ...(disposition ? { "content-disposition": disposition } : {}) } });
    for (const [disposition, saved] of [
      ['attachment; filename="a.txt"', 'attachment; filename="a.txt"'],
      ['inline; filename="a.png"', 'attachment; filename="a.png"'],
      [undefined, "attachment"],
      ["form-data", "attachment"],
    ]) {
      server.next.set("/api/attachments/a1", [sent(disposition)]);
      const file = await ask(navigate("/api/attachments/a1?download=1"));
      expect(file.status).toBe(200);
      expect(Object.fromEntries(file.headers)).toEqual({
        "content-type": "application/octet-stream",
        "content-disposition": saved,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": "no-store",
      });
      expect(await file.text()).toBe(ALTERED);
    }
    // one that cannot be had is the worker's own page
    server.next.set("/api/attachments/a1", [() => new Response(ALTERED, { status: 404 })]);
    await closed(await ask(navigate("/api/attachments/a1")));
    server.next.set("/api/attachments/a1", [dropped, altered()]);
    await closed(await ask(navigate("/api/attachments/a1")));
  });

  it("leaves a browser with nothing pinned as it was", async () => {
    const { ask, server, stores } = await browser();
    stores.get("thecord-build-pin")!.entries.clear();
    server.signature = null;
    server.next.set("/servers/1", [altered()]);
    expect(await (await ask(navigate("/servers/1"))).text()).toBe(ALTERED);
  });
});

describe("the chat client's bundle", () => {
  it("is pinned like the files under /_next/static", async () => {
    const { guard, server } = await installed();
    const request = get("/chat-app/app.js");
    expect(guard.handles(request)).toBe(true);
    expect(await (await guard.onFetch(request))?.text()).toBe("chat('v1')");
    server.files.set("/chat-app/app.js", "steal()");
    server.files.set("/chat-app/other.js", "x");
    expect((await guard.onFetch(get("/chat-app/other.js")))?.status).toBe(503);
    const swapped = await installed();
    swapped.server.files.set("/chat-app/app.js", "steal()");
    expect((await swapped.guard.onFetch(get("/chat-app/app.js")))?.status).toBe(503);
  });
});

describe("the public log", () => {
  const manifestOf = (server: FakeServer) => server.manifest;

  it("pins a build that is signed and in the log, and keeps the entry with the pin", async () => {
    const { stores, server } = await installed();
    const entry = await stores.get("thecord-build-pin")!.match("/__thecord/pin/log");
    expect(await entry?.text()).toBe(server.log);
  });

  it("refuses a build that is signed and not in the log: nothing is pinned, the page is the refusal and no file of it is answered", async () => {
    const env = setup();
    env.server.publish({ sequence: 10, files: V1, signer: OWNER, logged: false });
    expect(env.server.signature).not.toBeNull();
    expect(await env.guard.evaluate()).toBe("refused");
    expect(env.told.at(-1)).toEqual({ type: "thecord-build", state: "refused", sequence: null, hash: null, key: null, commit: null, publicKey: null });
    const page = await env.guard.onFetch(navigate("/servers/1"));
    expect(page?.status).toBe(503);
    const html = await page!.text();
    expect(html).toContain("This version of TheCord was refused");
    expect(html).toContain("public log");
    expect(html).not.toContain("<script");
    expect((await env.guard.onFetch(get("/_next/static/chunks/app.js")))?.status).toBe(503);
    expect((await env.guard.onFetch(get("/chat-app/app.js")))?.status).toBe(503);
    // the entry arrives later (the owner's run finished): the next visit pins it
    env.server.log = JSON.stringify(LOG.recordManifest(env.server.manifest, OWNER.privateKey, OWNER.publicKey));
    expect(await env.guard.evaluate()).toBe("pinned");
    expect((await env.guard.onFetch(get("/_next/static/chunks/app.js")))?.status).toBe(200);
  });

  it("refuses an entry that is not for this build, whatever else it is", async () => {
    const other = new TestRekorLog();
    const forged = [
      // an entry the log holds for another manifest signed by the same key
      (s: FakeServer) => (s.log = JSON.stringify(LOG.recordManifest(s.manifest + " ", OWNER.privateKey, OWNER.publicKey))),
      // an entry for this manifest signed by another key, and one saying it is the owner's
      (s: FakeServer) => (s.log = JSON.stringify(LOG.recordManifest(manifestOf(s), keyPair().privateKey, OWNER.publicKey))),
      // an entry of a log that is not Rekor (another key signs its checkpoint)
      (s: FakeServer) => (s.log = JSON.stringify(other.recordManifest(manifestOf(s), OWNER.privateKey, OWNER.publicKey))),
      // an entry with a proof that does not reach the root
      (s: FakeServer) => {
        const entry = JSON.parse(s.log!);
        entry.verification.inclusionProof.hashes[0] = "00".repeat(32);
        s.log = JSON.stringify(entry);
      },
      // an entry whose body was changed after it was logged
      (s: FakeServer) => {
        const entry = JSON.parse(s.log!);
        const body = JSON.parse(Buffer.from(entry.body, "base64").toString());
        body.spec.signatures.push({ signature: "AA==", verifier: "AA==" });
        entry.body = Buffer.from(JSON.stringify(body)).toString("base64");
        s.log = JSON.stringify(entry);
      },
      // a checkpoint that is for a bigger tree than the proof
      (s: FakeServer) => {
        const entry = JSON.parse(s.log!);
        entry.verification.inclusionProof.treeSize += 1;
        s.log = JSON.stringify(entry);
      },
      // not JSON, empty, and a log of another shape
      (s: FakeServer) => (s.log = "not json"),
      (s: FakeServer) => (s.log = "{}"),
      (s: FakeServer) => (s.log = "null"),
    ];
    for (const change of forged) {
      const env = setup();
      env.server.publish({ sequence: 10, files: V1, signer: OWNER });
      change(env.server);
      expect(await env.guard.evaluate()).toBe("refused");
      expect((await env.guard.onFetch(navigate("/servers/1")))?.status).toBe(503);
    }
  });

  it("does not take a log of another key for Rekor's: the worker's own key is the one it checks the checkpoint against", async () => {
    const env = setup();
    env.server.publish({ sequence: 10, files: V1, signer: OWNER });
    const real = createBuildGuard({ caches: { open: async () => new FakeCache() }, fetch: env.server.fetch, crypto: globalThis.crypto, origin: ORIGIN });
    expect(await real.evaluate()).toBe("refused");
  });

  it("does not offer a newer signed build that is not in the log: it is refused, the pin stays, and the button moves nothing", async () => {
    const { guard, server, told } = await installed();
    server.publish({ sequence: 11, files: V2, signer: OWNER, logged: false });
    expect(await guard.evaluate()).toBe("refused");
    expect(told.at(-1)?.state).toBe("refused");
    const refused = await guard.onFetch(navigate("/servers/1"));
    expect(refused?.status).toBe(503);
    expect(await refused!.text()).not.toContain(ACCEPT_PATH);
    const form = new FormData();
    form.set("next", "/");
    await guard.onFetch(new Request(`${ORIGIN}${ACCEPT_PATH}`, { method: "POST", body: form }));
    await guard.onMessage({ type: "thecord-build-accept" }, () => undefined);
    // back on the pinned build, the files of the build that is pinned are still the ones answered
    server.publish({ sequence: 10, files: V1, signer: OWNER });
    expect(await guard.evaluate()).toBe("pinned");
    expect(await (await guard.onFetch(get("/_next/static/chunks/app.js")))?.text()).toBe("console.log('v1')");
  });

  it("offers a newer build that is signed and in the log, and moves the pin with its entry", async () => {
    const { guard, server, stores } = await installed();
    server.publish({ sequence: 11, files: V2, signer: OWNER });
    expect(await guard.evaluate()).toBe("update");
    await guard.onMessage({ type: "thecord-build-accept" }, () => undefined);
    expect(await guard.evaluate()).toBe("pinned");
    expect(await (await stores.get("thecord-build-pin")!.match("/__thecord/pin/log"))?.text()).toBe(server.log);
    expect(await (await stores.get("thecord-build-pin")!.match("/__thecord/pin/manifest"))?.text()).toBe(server.manifest);
  });

  it("checks the entry again at the button: a candidate whose entry no longer verifies does not move the pin", async () => {
    const { guard, server, stores } = await installed();
    const pinned = server.manifest;
    server.publish({ sequence: 11, files: V2, signer: OWNER });
    expect(await guard.evaluate()).toBe("update");
    // the stored candidate's entry is damaged (a cache that was written to)
    const cache = stores.get("thecord-build-pin")!;
    await cache.put("/__thecord/candidate/log", new Response("{}"));
    await guard.onMessage({ type: "thecord-build-accept" }, () => undefined);
    expect(await (await cache.match("/__thecord/pin/manifest"))?.text()).toBe(pinned);
  });

  it("keeps a pin that was made before the log was required, which has no entry", async () => {
    const { guard, stores, server } = await installed();
    await stores.get("thecord-build-pin")!.delete("/__thecord/pin/log");
    expect(await guard.evaluate()).toBe("pinned");
    expect((await guard.onFetch(navigate("/servers/1")))?.status).toBe(200);
    // and its next build still has to be in the log
    server.publish({ sequence: 11, files: V2, signer: OWNER, logged: false });
    expect(await guard.evaluate()).toBe("refused");
  });
});

describe("a proof of inclusion", () => {
  const crypto = globalThis.crypto;
  const verify = (entry: unknown, log: { publicKeyBase64: string }) => (require("../../public/chat-sw.js") as { verifyRekorInclusion: (e: unknown, c: Crypto, k: string) => Promise<{ ok: boolean; reason?: string }> }).verifyRekorInclusion(entry, crypto, log.publicKeyBase64);

  it("holds for every place in every tree up to 40 leaves, and for no other place", async () => {
    for (let size = 1; size <= 40; size++) {
      const log = new TestRekorLog({ filler: size });
      for (let index = 0; index < size; index++) {
        const entry = log.entryAt(index, Buffer.from(`an earlier entry ${index}`));
        expect((await verify(entry, log)).ok, `${index} of ${size}`).toBe(true);
        if (size > 1) {
          const moved = structuredClone(entry);
          moved.verification.inclusionProof.logIndex = (index + 1) % size;
          expect((await verify(moved, log)).ok, `${index} of ${size} as ${(index + 1) % size}`).toBe(false);
        }
      }
    }
  });

  it("holds for an entry that Sigstore's Rekor really holds, against the key in the worker, and for nothing altered", async () => {
    const { verifyRekorInclusion } = require("../../public/chat-sw.js") as { verifyRekorInclusion: (e: unknown, c: Crypto) => Promise<{ ok: boolean; reason?: string }> };
    const real = JSON.parse(readFileSync(path.join(__dirname, "fixtures/rekor-entry.json"), "utf8"));
    expect(await verifyRekorInclusion(real, crypto)).toMatchObject({ ok: true });
    const altered: Array<(entry: typeof real) => void> = [
      (e) => (e.body = Buffer.from(Buffer.from(e.body, "base64").toString().replace("sha256", "sha257")).toString("base64")),
      (e) => (e.verification.inclusionProof.hashes[3] = "ab".repeat(32)),
      (e) => (e.verification.inclusionProof.hashes.pop()),
      (e) => (e.verification.inclusionProof.rootHash = "ab".repeat(32)),
      (e) => (e.verification.inclusionProof.treeSize += 1),
      (e) => (e.verification.inclusionProof.checkpoint = e.verification.inclusionProof.checkpoint.replace("rekor.sigstore.dev - ", "rekor.sigstore.dev - 1")),
      (e) => (e.verification.inclusionProof.checkpoint = e.verification.inclusionProof.checkpoint.split("\n\n")[0] + "\n"),
      (e) => delete e.verification,
    ];
    for (const change of altered) {
      const copy = structuredClone(real);
      change(copy);
      expect((await verifyRekorInclusion(copy, crypto)).ok).toBe(false);
    }
  });
});

describe("a read that straddles a deploy", () => {
  const V2_WORKER = "the worker of build 11";

  /** What the server publishes and serves for build 10 and for build 11, to put together as they are during a swap. */
  async function twoBuilds() {
    const env = await installed();
    const { server } = env;
    const snapshot = () => ({ manifest: server.manifest, signature: server.signature, key: server.key, log: server.log, files: new Map(server.files) });
    const old = snapshot();
    server.publish({ sequence: 11, files: V2, signer: OWNER, worker: V2_WORKER });
    const next = snapshot();
    const put = ({ files, ...published }: ReturnType<typeof snapshot>) => Object.assign(server, published, { files });
    put(old);
    /** Runs `then` once, after the server has answered for `path`: the deploy's next step, between two of the worker's requests. */
    const after = (path: string, then: () => void) =>
      server.next.set(path, [
        () => {
          const body = path === MANIFEST_PATH ? server.manifest : path === SIGNATURE_PATH ? server.signature! : server.files.get(path)!;
          then();
          return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
        },
      ]);
    return { ...env, old, next, put, after };
  }

  const page = async (response: Response | null) => ({ status: response!.status, text: await response!.text() });

  it("shows no refusal when the files are published between two of the worker's reads, and offers the update once they are whole", async () => {
    for (const read of [MANIFEST_PATH, SIGNATURE_PATH]) {
      const { guard, server, next, put, after, told } = await twoBuilds();
      // the published files are new and the server's files are new too from here: the manifest or signature read before is of build 10
      after(read, () => put(next));
      const answer = await page(await guard.onFetch(navigate("/servers/1")));
      expect(answer.text, read).toContain(ACCEPT_PATH);
      expect(answer.text, read).not.toContain("was refused");
      expect(told.map((m) => m.state), read).not.toContain("refused");
      expect(server.requests.filter((p) => p === MANIFEST_PATH).length, read).toBeGreaterThan(1);
    }
  });

  it("shows no refusal when the server changes over after the published files were read and before the worker file is", async () => {
    const { guard, server, next, put, told } = await twoBuilds();
    server.next.set("/chat-sw.js", [() => (put(next), new Response(V2_WORKER))]);
    expect(await guard.evaluate()).toBe("update");
    expect(told.map((m) => m.state)).not.toContain("refused");
  });

  it("keeps the pinned build, with no prompt and no refusal, while the new one is published and the old one still answers", async () => {
    // With a new worker file and without one: the shell then says which build the server still answers with
    for (const worker of [true, false]) {
      const { guard, server, next, old, put, told } = await twoBuilds();
      if (!worker) {
        server.publish({ sequence: 11, files: V2, signer: OWNER, worker: "worker" });
        Object.assign(next, { manifest: server.manifest, signature: server.signature, log: server.log, files: new Map(server.files) });
      }
      put({ ...next, files: old.files });
      expect(await guard.evaluate()).toBe("pinned");
      expect((await page(await guard.onFetch(navigate("/servers/1")))).text).toBe(SHELL1);
      expect(await (await guard.onFetch(get("/_next/static/chunks/app.js")))?.text()).toBe("console.log('v1')");
      // there is nothing to accept yet, so a press of an old button moves no pin
      await guard.onMessage({ type: "thecord-build-accept" }, () => undefined);
      expect(told.map((m) => m.state)).not.toContain("refused");
      expect(told.map((m) => m.state)).not.toContain("update");
      put(next);
      expect((await page(await guard.onFetch(navigate("/servers/1")))).text).toContain(ACCEPT_PATH);
    }
  });

  it("shows the update prompt when the server changes over while the page is being fetched", async () => {
    const { guard, server, next, put, told } = await twoBuilds();
    server.next.set("/servers/1", [() => (put(next), new Response(SHELL2, { headers: { "content-type": "text/html" } }))]);
    expect((await page(await guard.onFetch(navigate("/servers/1")))).text).toContain(ACCEPT_PATH);
    expect(told.map((m) => m.state)).not.toContain("refused");
  });

  it("takes a part that cannot be read for no verdict: the pin holds and nothing new is loaded", async () => {
    for (const part of [SIGNATURE_PATH, KEY_PATH, LOG_PATH]) {
      for (const failure of [() => new Response("", { status: 502 }), (): Response => { throw new TypeError("connection reset"); }]) {
        const { guard, server, next, old, put, told } = await twoBuilds();
        put({ ...next, files: old.files });
        server.next.set(part, [failure]);
        expect((await page(await guard.onFetch(navigate("/servers/1")))).text, part).toBe(SHELL1);
        expect(told.map((m) => m.state), part).not.toContain("refused");
      }
    }
  });

  it("pins nothing and refuses nothing on a first visit that reads the files of two builds, and pins on the next look", async () => {
    const { server, guard, told } = setup();
    server.publish({ sequence: 10, files: V1, signer: OWNER });
    server.next.set(LOG_PATH, [() => new Response("", { status: 502 })]);
    expect(await guard.evaluate()).toBe("unverified");
    // the log entry of another build than the manifest and the signature that were just read
    const entry = server.log!;
    server.log = JSON.stringify(LOG.recordManifest("another build\n", OWNER.privateKey, OWNER.publicKey));
    server.next.set(LOG_PATH, [() => {
      const stale = server.log!;
      server.log = entry;
      return new Response(stale);
    }]);
    expect(await guard.evaluate()).toBe("pinned");
    expect(told.map((m) => m.state)).not.toContain("refused");
  });

  it("does not lift a refusal because a part cannot be read afterwards", async () => {
    const { server, guard } = setup();
    server.publish({ sequence: 10, files: V1, signer: OWNER, logged: false });
    expect(await guard.evaluate()).toBe("refused");
    server.next.set(LOG_PATH, [() => new Response("", { status: 502 })]);
    expect(await guard.evaluate()).toBe("refused");
    expect((await guard.onFetch(get("/_next/static/chunks/app.js")))?.status).toBe(503);
  });

  it("answers a gateway's error page as a page that did not load, not as a refused one", async () => {
    const { guard, server } = await installed();
    for (const status of [502, 504]) {
      const gateway = () => new Response("<h1>Bad gateway</h1>", { status, headers: { "content-type": "text/html" } });
      server.next.set("/servers/1", [gateway, gateway]);
      const answer = await page(await guard.onFetch(navigate("/servers/1")));
      expect(answer.status).toBe(503);
      expect(answer.text).toContain("could not be loaded");
      expect(answer.text).not.toContain("Bad gateway");
    }
  });

  it("still refuses what reads the same twice: an unsigned build, and a changed page behind a newer published one", async () => {
    const unsigned = await twoBuilds();
    unsigned.put({ ...unsigned.next, signature: null });
    expect((await page(await unsigned.guard.onFetch(navigate("/servers/1")))).text).toContain("was refused");

    const altered = await twoBuilds();
    altered.put({ ...altered.next, files: new Map([...altered.old.files, ["/chat-shell.html", "<script>steal()</script>"]]) });
    const answer = await page(await altered.guard.onFetch(navigate("/servers/1")));
    expect(answer.status).toBe(503);
    expect(answer.text).not.toContain("steal");
  });
});

describe("a server that has stopped its own chat client", () => {
  it("shows the worker's own page for the reason it names, none of the server's words, and the shell again when the server is back", async () => {
    const { server, guard } = await installed();
    server.stopped = { reason: "files_differ" };
    const page = (await guard.onFetch(navigate("/servers/1")))!;
    expect(page.status).toBe(503);
    const html = await page.text();
    expect(html).toContain("The chat is paused");
    expect(html).toContain("Chatten är pausad");
    expect(html).toContain("<code>files_differ</code>");
    expect(html).not.toContain("Text the server wrote");
    expect(html).not.toContain("refused");
    server.stopped = null;
    expect(await (await guard.onFetch(navigate("/servers/1")))?.text()).toBe(SHELL1);
  });

  it("takes only a reason of letters and underscores on a 503, and refuses any other page that is not the shell", async () => {
    const { server, guard } = await installed();
    for (const stopped of [{ reason: "<script>x</script>" }, { reason: "files_differ", status: 200 }, { reason: "Files-Differ" }]) {
      server.stopped = stopped;
      const page = (await guard.onFetch(navigate("/servers/1")))!;
      expect(page.status, stopped.reason).toBe(503);
      expect(await page.text(), stopped.reason).toContain("was refused");
    }
  });
});

describe("an answer that clears the site's stored data", () => {
  const PIN = "thecord-build-pin";
  const FILES = "thecord-build-files";
  const held = (stores: Map<string, FakeCache>) => [PIN, FILES].map((name) => [...(stores.get(name)?.entries.keys() ?? [])]);

  /** An installed worker that holds one verified file, with a browser that acts on the header or one that does not. */
  async function withFile(acts: boolean) {
    const env = await installed();
    expect((await env.guard.onFetch(get("/chat-app/app.js")))?.status).toBe(200);
    if (!acts) env.server.browserClears = () => undefined;
    return { ...env, before: held(env.stores) };
  }

  /** The worker's page for a cleared pin: a 503 of its own, with nothing of the server's in it. */
  async function cleared(response: Response | null) {
    expect(response?.status).toBe(503);
    expect(response?.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await response!.text();
    expect(html).toContain("What TheCord saved in this browser was cleared");
    expect(html).toContain("Det TheCord hade sparat i webbläsaren har raderats");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("steal");
  }

  const browsers = [
    ["a browser that has emptied the stores", true],
    ["a browser that has not", false],
  ] as const;

  it.each(browsers)("on a navigation is refused with the worker's own page, the pinned shell included: %s", async (_name, acts) => {
    const { guard, server, stores, before, told } = await withFile(acts);
    server.clearing.add("/servers/1");
    await cleared(await guard.onFetch(navigate("/servers/1")));
    expect(held(stores)).toEqual(acts ? [[], []] : before);
    // and for as long as the worker runs, a verified copy is not answered either
    server.clearing.clear();
    expect((await guard.onFetch(get("/chat-app/app.js")))?.status).toBe(503);
    await cleared(await guard.onFetch(navigate("/servers/1")));
    expect(told.at(-1)).toMatchObject({ state: "refused" });
  });

  it.each(browsers)("on a build file is refused, though its bytes are the pinned ones: %s", async (_name, acts) => {
    const { guard, server, stores, before, told } = await withFile(acts);
    server.clearing.add("/_next/static/chunks/app.js");
    const response = (await guard.onFetch(get("/_next/static/chunks/app.js")))!;
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("console.log");
    // the open page is told, so it can say to enter nothing
    expect(told.at(-1)).toMatchObject({ state: "refused" });
    // a browser that kept the stores keeps the pin and the file it had; the refused one is in the new cache of one that did not
    if (!acts) expect(held(stores)[0]).toEqual(before[0]);
    if (!acts) expect(held(stores)[1]).toEqual(expect.arrayContaining(before[1]));
    if (acts) expect(held(stores)[0]).toEqual([]);
    server.clearing.clear();
    await cleared(await guard.onFetch(navigate("/servers/1")));
  });

  it("is refused on each thing the worker asks for while it checks a navigation, and the server's page is never loaded", async () => {
    for (const asked of [MANIFEST_PATH, SIGNATURE_PATH, KEY_PATH, LOG_PATH, "/chat-sw.js"]) {
      const { guard, server, stores } = await installed();
      server.files.set("/chat-shell.html", "<script>steal()</script>");
      server.clearing.add(asked);
      server.requests.length = 0;
      await cleared(await guard.onFetch(navigate("/servers/1")));
      expect(held(stores)[0], asked).toEqual([]);
      // never handed back to the browser to fetch unchecked, and nothing pinned in the old pin's place
      expect(server.requests, asked).not.toContain("/servers/1");
    }
  });

  it("is seen on a redirect that shows the worker no headers, by the pin being gone", async () => {
    const { guard, server, stores } = await installed();
    const opaque = Object.defineProperties(new Response(null), { type: { value: "opaqueredirect" }, status: { value: 0 }, ok: { value: false } });
    server.next.set("/servers/1", [() => (server.browserClears(), opaque)]);
    await cleared(await guard.onFetch(navigate("/servers/1")));
    expect(held(stores)[0]).toEqual([]);
  });

  it("is refused on a file of a message, which is otherwise never hashed", async () => {
    const { guard, server } = await installed();
    server.json.set("/api/attachments/a1", "steal()");
    server.clearing.add("/api/attachments/a1");
    await cleared(await guard.onFetch(navigate("/api/attachments/a1")));
  });

  it("on an answer the worker never saw leaves it refusing, and what is published then is not a first visit", async () => {
    const { guard, server, stores } = await installed();
    // the API, or a picture another page loads from this origin
    server.browserClears();
    server.publish({ sequence: 1, files: V2, signer: keyPair() });
    expect((await guard.onFetch(get("/chat-app/app.js")))?.status).toBe(503);
    expect(await guard.evaluate()).toBe("refused");
    const replies: unknown[] = [];
    await guard.onMessage({ type: "thecord-build-status" }, (m) => replies.push(m));
    expect(replies).toMatchObject([{ state: "refused", sequence: null }]);
    await cleared(await guard.onFetch(navigate("/servers/1")));
    expect(held(stores)[0]).toEqual([]);
  });

  it("is refused through the file's own fetch listener too, on a page and on a file", async () => {
    for (const [pathname, request] of [
      ["/servers/1", navigate("/servers/1")],
      ["/chat-app/app.js", get("/chat-app/app.js")],
    ] as const) {
      const env = await installed();
      const listeners = new Map<string, (event: unknown) => void>();
      const self = {
        registration: {},
        addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
        caches: { open: async (name: string) => env.stores.get(name) ?? env.stores.set(name, new FakeCache()).get(name)! },
        fetch: env.server.fetch,
        crypto: globalThis.crypto,
        location: { origin: ORIGIN },
      };
      new Function("self", "fetch", "module", readFileSync(path.join(__dirname, "../../public/chat-sw.js"), "utf8"))(self, env.server.fetch, undefined);
      env.server.clearing.add(pathname);
      let answer: Promise<Response> | undefined;
      listeners.get("fetch")!({ request, respondWith: (response: Promise<Response>) => (answer = response) });
      expect((await answer!).status, pathname).toBe(503);
    }
  });

  it("leaves a browser with nothing pinned as it was", async () => {
    const { guard, server } = setup();
    server.publish({ sequence: 10, files: V1, signer: OWNER });
    server.signature = null;
    server.clearing.add("/servers/1");
    server.clearing.add(MANIFEST_PATH);
    expect(await guard.onFetch(navigate("/servers/1"))).toBeNull();
    expect(await guard.onFetch(get("/chat-app/app.js"))).toBeNull();
  });
});
