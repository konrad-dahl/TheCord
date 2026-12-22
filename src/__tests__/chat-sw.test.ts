// @vitest-environment node
// The chat origin's build pin (public/chat-sw.js): what it pins, what it lets through, what it asks the person, and what it
// refuses. It runs here against a fake server, a fake cache and Node's own WebCrypto (which has Ed25519, as the browsers it
// is for do). Nothing in the worker waits on a timer, so nothing here advances one.
import { createRequire } from "node:module";
import { generateKeyPairSync, sign } from "node:crypto";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { createBuildGuard, MANIFEST_PATH, SIGNATURE_PATH, KEY_PATH, ACCEPT_PATH } = require("../../public/chat-sw.js") as {
  createBuildGuard: (env: unknown) => {
    evaluate: () => Promise<string>;
    handles: (request: Request) => boolean;
    onFetch: (request: Request) => Promise<Response | null>;
    onMessage: (data: unknown, reply: (message: unknown) => void) => Promise<void>;
  };
  MANIFEST_PATH: string;
  SIGNATURE_PATH: string;
  KEY_PATH: string;
  ACCEPT_PATH: string;
};

const ORIGIN = "https://chat.example.test";
const sha = (text: string | Buffer) => "sha384-" + createHash("sha384").update(text).digest("base64");

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}

/** What the server publishes and serves, which a test changes to play a deploy, an operator or an attacker. */
class FakeServer {
  files = new Map<string, string>();
  manifest = "";
  signature: string | null = null;
  key: string | null = null;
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

  publish({ sequence, files, signer, key = signer.publicKey, worker = this.files.get("/chat-sw.js") ?? "worker" }: { sequence: number; files: Record<string, string>; signer: ReturnType<typeof keyPair>; key?: string; worker?: string }) {
    this.files = new Map(Object.entries(files).map(([path, body]) => [path, body]));
    this.files.set("/chat-sw.js", worker);
    const listed = Object.fromEntries([...this.files].map(([path, body]) => [path.slice(1), sha(body)]));
    this.manifest = JSON.stringify({ app: "thecord", commit: "abc1234def", files: listed, sequence, version: 1 }, null, 2) + "\n";
    this.signature = sign(null, Buffer.from(this.manifest), signer.privateKey).toString("base64");
    this.key = key;
  }

  fetch = async (input: Request | string): Promise<Response> => {
    const request = typeof input === "string" ? new Request(input) : input;
    const path = new URL(request.url).pathname;
    this.requests.push(path);
    if (this.offline) throw new TypeError("offline");
    if (path === MANIFEST_PATH) return new Response(this.manifest);
    if (path === SIGNATURE_PATH) return this.signature === null ? new Response("", { status: 404 }) : new Response(this.signature);
    if (path === KEY_PATH) return this.key === null ? new Response("", { status: 404 }) : new Response(this.key);
    const target = this.redirects.get(path);
    if (target) return new Response(null, { status: 302, headers: { location: target } });
    const data = this.json.get(path);
    if (data !== undefined) return new Response(data, { headers: { "content-type": "application/json" } });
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
  const told: { state: string; sequence: number | null }[] = [];
  const clients = { matchAll: async () => [{ postMessage: (m: { state: string; sequence: number | null }) => told.push(m) }] };
  const guard = createBuildGuard({
    caches: { open: async (name: string) => (stores.get(name) ?? stores.set(name, new FakeCache()).get(name)!) },
    fetch: server.fetch,
    crypto: globalThis.crypto,
    origin: ORIGIN,
    clients,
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

  it("lets a navigation through when the published manifest is the pinned one, and when the server cannot be reached", async () => {
    const { guard, server } = await installed();
    const passed = await guard.onFetch(navigate("/servers/1"));
    expect(passed?.status).toBe(200);
    expect(await passed?.text()).toBe(SHELL1);
    server.offline = true;
    expect(await guard.onFetch(navigate("/servers/1"))).toBeNull();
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

  it("lets redirects, JSON, /chat-start and /chat-session through untouched", async () => {
    const { guard, server } = await installed();
    server.redirects.set("/servers", "/chat-start?next=%2Fservers");
    server.json.set("/api/me", "{}");
    server.requests.length = 0;
    const redirect = await guard.onFetch(navigate("/servers"));
    expect(redirect?.status).toBe(302);
    expect(redirect?.headers.get("location")).toBe("/chat-start?next=%2Fservers");
    const json = await guard.onFetch(navigate("/api/me"));
    expect(json?.headers.get("content-type")).toBe("application/json");
    expect(await json?.text()).toBe("{}");
    // the hand-over's ticket works once: the worker does not spend it by fetching it
    server.requests.length = 0;
    for (const path of ["/chat-start", "/chat-enter", "/chat-session?ticket=t"]) {
      expect(await guard.onFetch(navigate(path))).toBeNull();
    }
    expect(server.requests.filter((path) => ["/chat-start", "/chat-enter", "/chat-session"].includes(path))).toEqual([]);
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
