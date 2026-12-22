// The chat origin's build pin (docs/decisions/chat-origin.md, docs/build-verification.md). Plain JavaScript with no imports,
// because it is served as it is and its own hash is in the published manifest.
//
// The first time it sees a build manifest whose signature verifies against the published key (Ed25519), it pins the
// manifest and the key. From then on a script, style or wasm file under /_next/static or /chat-app/ is answered only when its sha384 is
// in the pinned manifest. On a navigation it fetches the published manifest again: a different one that verifies against
// the pinned key and has a higher sequence is a new build, and the worker answers the navigation with its own page that asks
// the person to update (a form, no script); one that does not verify is refused. A page the chat origin answers (a navigation
// whose response is text/html) is hashed as well and must be the pinned chat-shell.html. Only a press of that button, or the same
// message from the chat page's prompt, moves the pin. Nothing here runs on a timer: every check is a navigation, a request
// for a file, or a message.
"use strict";

const PIN_CACHE = "thecord-build-pin";
const FILE_CACHE = "thecord-build-files";
const MANIFEST_PATH = "/.well-known/thecord/build-manifest.json";
const SIGNATURE_PATH = "/.well-known/thecord/build-manifest.sig";
const KEY_PATH = "/.well-known/thecord/build-key";
const ACCEPT_PATH = "/.well-known/thecord/accept-update";
const WORKER_FILE = "chat-sw.js";
// The one HTML page of the chat client, a build file like any other: a page the chat origin answers must hash to this entry
const SHELL_FILE = "chat-shell.html";
// The session's own hand-over, whose ticket works once: the worker never fetches these itself
const HANDOVER_PATHS = ["/chat-start", "/chat-enter", "/chat-session"];
const MESSAGE = "thecord-build";
const STATUS = "thecord-build-status";
const ACCEPT = "thecord-build-accept";

// What a pinned or candidate record is stored as: one cache entry per part, under a path of its own
const PARTS = ["manifest", "signature", "key"];
const pinUrl = (slot, part) => `/__thecord/${slot}/${part}`;

function bytesFromBase64(text) {
  const raw = atob(String(text).trim());
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function base64FromBytes(bytes) {
  let raw = "";
  for (const byte of new Uint8Array(bytes)) raw += String.fromCharCode(byte);
  return btoa(raw);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** A same-origin path to return to after the update, or "/" for anything else. */
function safeNext(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

function parseManifest(text) {
  try {
    const manifest = JSON.parse(text);
    if (manifest && manifest.version === 1 && Number.isFinite(manifest.sequence) && manifest.files && typeof manifest.files === "object") return manifest;
  } catch {
    // not JSON: not a manifest
  }
  return null;
}

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
};

function page(title, body, status) {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#1b1a19;color:#ede7dc;margin:0;padding:2rem}` +
    `main{max-width:36rem;margin:0 auto}button{font:inherit;padding:.75rem 1.25rem;min-height:44px;border:0;border-radius:6px;background:#e69f0c;color:#201c16;cursor:pointer}` +
    `code{background:#2e2c29;padding:.1rem .3rem;border-radius:4px}</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

/**
 * The worker's logic, with its environment passed in so a test can run it: caches, fetch, crypto, the page's origin and
 * the clients. `createBuildGuard` is what the events below call.
 */
function createBuildGuard(env) {
  const { caches, fetch: network, crypto, origin } = env;
  let current = "unverified";
  let checking = null;

  async function cacheOf(name) {
    return caches.open(name);
  }

  async function readSlot(slot) {
    const cache = await cacheOf(PIN_CACHE);
    const out = {};
    for (const part of PARTS) {
      const hit = await cache.match(pinUrl(slot, part));
      if (!hit) return null;
      out[part] = await hit.text();
    }
    const manifest = parseManifest(out.manifest);
    return manifest ? { ...out, parsed: manifest } : null;
  }

  async function writeSlot(slot, record) {
    const cache = await cacheOf(PIN_CACHE);
    for (const part of PARTS) await cache.put(pinUrl(slot, part), new Response(record[part], { headers: { "Content-Type": "text/plain" } }));
  }

  async function clearSlot(slot) {
    const cache = await cacheOf(PIN_CACHE);
    for (const part of PARTS) await cache.delete(pinUrl(slot, part));
  }

  async function fetchText(path) {
    try {
      const response = await network(new Request(new URL(path, origin), { cache: "no-store", credentials: "omit" }));
      return response.ok ? await response.text() : null;
    } catch {
      return null;
    }
  }

  /** The manifest, its signature and the key the server publishes, or null when any is missing (offline, unsigned). */
  async function fetchPublished() {
    const manifest = await fetchText(MANIFEST_PATH);
    if (manifest === null) return null;
    const signature = await fetchText(SIGNATURE_PATH);
    const key = await fetchText(KEY_PATH);
    return { manifest, signature, key, parsed: parseManifest(manifest) };
  }

  /** "valid", "invalid" (a bad or missing signature, key or manifest) or "unsupported" (this browser has no Ed25519). */
  async function verify(manifest, signature, key) {
    if (!signature || !key) return "invalid";
    let publicKey;
    let bytes;
    let sig;
    try {
      bytes = bytesFromBase64(key);
      sig = bytesFromBase64(signature);
    } catch {
      return "invalid";
    }
    try {
      publicKey = await crypto.subtle.importKey("spki", bytes, { name: "Ed25519" }, false, ["verify"]);
    } catch (error) {
      return error && error.name === "NotSupportedError" ? "unsupported" : "invalid";
    }
    try {
      return (await crypto.subtle.verify({ name: "Ed25519" }, publicKey, sig, new TextEncoder().encode(manifest))) ? "valid" : "invalid";
    } catch {
      return "invalid";
    }
  }

  async function sha384(buffer) {
    return "sha384-" + base64FromBytes(await crypto.subtle.digest("SHA-384", buffer));
  }

  /** Pins the published manifest when nothing is pinned yet and its signature verifies. Answers the state. */
  async function pinFirst() {
    const published = await fetchPublished();
    if (!published || !published.parsed) return "unverified";
    if ((await verify(published.manifest, published.signature, published.key)) !== "valid") return "unverified";
    await writeSlot("pin", { manifest: published.manifest, signature: published.signature, key: published.key });
    return "pinned";
  }

  /**
   * What the pin is, for the page to tell the groups it is in (src/lib/e2ee/builds.ts): the manifest's sequence, the sha384 of the
   * manifest's bytes and the sha384 of the key text that signed it. All null when nothing is pinned. The commit the manifest names
   * and the key text itself ride along for the page to show the person (BuildInfo); no group compares them.
   */
  async function pinInfo() {
    const pin = await readSlot("pin");
    if (!pin) return { sequence: null, hash: null, key: null, commit: null, publicKey: null };
    const encoder = new TextEncoder();
    return {
      sequence: pin.parsed.sequence,
      hash: await sha384(encoder.encode(pin.manifest)),
      key: await sha384(encoder.encode(pin.key.trim())),
      commit: typeof pin.parsed.commit === "string" ? pin.parsed.commit : null,
      publicKey: pin.key.trim(),
    };
  }

  async function tell(state) {
    current = state;
    if (!env.clients) return;
    const info = await pinInfo();
    for (const client of await env.clients.matchAll({ type: "window" })) client.postMessage({ type: MESSAGE, state, ...info });
  }

  /** Compares what the server publishes now with the pin. One check at a time; the answer is the state, and it is told to the pages. */
  async function evaluate() {
    if (!checking) {
      checking = (async () => {
        try {
          const pin = await readSlot("pin");
          if (!pin) {
            const state = await pinFirst();
            await tell(state);
            return state;
          }
          const published = await fetchPublished();
          // Offline, or the server answers no manifest: nothing to compare, and the pin still holds every file
          if (!published) return current === "update" || current === "refused" ? current : "pinned";
          let state = "pinned";
          let candidate = null;
          if (published.manifest !== pin.manifest || published.signature !== pin.signature) {
            const verdict = published.parsed && published.key === pin.key ? await verify(published.manifest, published.signature, pin.key) : "invalid";
            if (verdict === "valid" && published.parsed.sequence > pin.parsed.sequence) {
              candidate = { manifest: published.manifest, signature: published.signature, key: pin.key };
              state = "update";
            } else {
              state = "refused";
            }
          }
          // The worker file the server hands out must be the pinned one, or the one the candidate names
          if (state !== "refused") {
            const expected = (candidate ? parseManifest(candidate.manifest) : pin.parsed).files[WORKER_FILE];
            const served = await network(new Request(new URL("/" + WORKER_FILE, origin), { cache: "no-store", credentials: "omit" })).catch(() => null);
            if (served && served.ok && expected && (await sha384(await served.arrayBuffer())) !== expected) state = "refused";
          }
          if (candidate && state === "update") await writeSlot("candidate", candidate);
          else await clearSlot("candidate");
          await tell(state);
          return state;
        } finally {
          checking = null;
        }
      })();
    }
    return checking;
  }

  /** Moves the pin to the candidate, which verified against the pinned key when it was stored and is checked again now. */
  async function accept() {
    const pin = await readSlot("pin");
    const candidate = await readSlot("candidate");
    if (!pin || !candidate) return false;
    if (candidate.key !== pin.key || (await verify(candidate.manifest, candidate.signature, pin.key)) !== "valid") return false;
    if (candidate.parsed.sequence <= pin.parsed.sequence) return false;
    await writeSlot("pin", candidate);
    await clearSlot("candidate");
    await (await cacheOf(FILE_CACHE)).keys().then(async (keys) => {
      const cache = await cacheOf(FILE_CACHE);
      for (const key of keys) await cache.delete(key);
    });
    await tell("pinned");
    return true;
  }

  function blocked(reason) {
    return new Response(`Blocked by the pinned build: ${reason}`, { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }

  /** A script, style or wasm file of the build: answered only if its hash is in the pinned manifest. */
  async function guardedFile(request, path) {
    const pin = await readSlot("pin");
    if (!pin) return null;
    const expected = pin.parsed.files[path.slice(1)];
    if (!expected) {
      void evaluate();
      return blocked("not in the pinned manifest");
    }
    const files = await cacheOf(FILE_CACHE);
    const stored = await files.match(`/__verified/${encodeURIComponent(path)}/${encodeURIComponent(expected)}`);
    if (stored) return stored;
    const response = await network(request);
    if (!response.ok) return response;
    const body = await response.arrayBuffer();
    if ((await sha384(body)) !== expected) {
      void evaluate();
      return blocked("the file differs from the pinned manifest");
    }
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.set("content-length", String(body.byteLength));
    await files.put(`/__verified/${encodeURIComponent(path)}/${encodeURIComponent(expected)}`, new Response(body.slice(0), { status: 200, headers }));
    return new Response(body, { status: 200, headers });
  }

  function updatePage(candidate, url) {
    const commit = String(candidate?.parsed.commit ?? "").replace(/[^0-9a-f]/gi, "").slice(0, 12);
    const next = escapeHtml(safeNext(url.pathname + url.search));
    return page(
      "TheCord update / uppdatering",
      `<h1>A new version of TheCord is ready</h1>` +
        `<p>The chat has changed since you last opened it. The change is signed by TheCord's owner key${commit ? ` (build <code>${escapeHtml(commit)}</code>)` : ""}, and none of it has been loaded.</p>` +
        `<h1>En ny version av TheCord är redo</h1><p>Chatten har ändrats sedan du senast öppnade den. Ändringen är signerad med TheCords ägarnyckel och inget av den har laddats.</p>` +
        `<form method="post" action="${ACCEPT_PATH}"><input type="hidden" name="next" value="${next}"><button type="submit">Update / Uppdatera</button></form>`,
      200,
    );
  }

  function refusedPage() {
    return page(
      "TheCord refused / nekades",
      `<h1>This version of TheCord was refused</h1><p>The files the server sent are not the ones you installed, and the change is not signed by TheCord's owner key. Nothing of it was loaded. Do not enter anything here.</p>` +
        `<h1>Den här versionen av TheCord nekades</h1><p>Filerna servern skickade är inte de du installerade, och ändringen är inte signerad med TheCords ägarnyckel. Inget av dem laddades. Skriv inte in något här.</p>`,
      503,
    );
  }

  const isHtml = (response) => /^\s*text\/html\b/i.test(response.headers.get("content-type") ?? "");

  /** The same navigation again, past the browser's HTTP cache. */
  function fetchFresh(request) {
    return network(new Request(request, { cache: "no-store" }));
  }

  /**
   * Fetches a navigation and answers it only when it is not a page, or is the pinned shell. The bytes that are hashed are the
   * bytes that are answered: the page is never fetched a second time for the browser. A body that was already consumed, or
   * that does not hash as pinned and may be a copy from the HTTP cache, is fetched again with cache "no-store" before anything
   * is decided. Null when the server cannot be reached; { mismatch: true } when the page is not the pinned shell.
   */
  async function guardedPage(request, expected) {
    let response;
    try {
      response = await network(request);
    } catch {
      return null;
    }
    // A redirect, JSON, an image: not a page, and passed on as it came
    if (!isHtml(response)) return { response };
    let fresh = request.cache === "no-store";
    let body = response.bodyUsed ? null : await response.arrayBuffer();
    if (body === null || (!fresh && (!expected || (await sha384(body)) !== expected))) {
      try {
        response = await fetchFresh(request);
      } catch {
        return null;
      }
      fresh = true;
      if (!isHtml(response)) return { response };
      body = response.bodyUsed ? null : await response.arrayBuffer();
    }
    if (!expected || body === null || (await sha384(body)) !== expected) return { mismatch: true };
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.set("content-length", String(body.byteLength));
    return { response: new Response(body, { status: response.status, statusText: response.statusText, headers }) };
  }

  async function navigation(request, url) {
    const state = await evaluate();
    if (state === "update") return updatePage(await readSlot("candidate"), url);
    if (state === "refused") return refusedPage();
    if (HANDOVER_PATHS.includes(url.pathname)) return null;
    const pin = await readSlot("pin");
    if (!pin) return null;
    const answer = await guardedPage(request, pin.parsed.files[SHELL_FILE]);
    if (!answer) return null;
    if (answer.response) return answer.response;
    // Not the pinned shell, or the manifest names none: nothing the server sent is loaded. A newer signed build may be why.
    if ((await evaluate()) === "update") return updatePage(await readSlot("candidate"), url);
    return refusedPage();
  }

  /** The files the pin covers: the Next build, the chat client's bundle (public/chat-app) and wasm. */
  const isBuildFile = (path) => path.startsWith("/_next/static/") || path.startsWith("/chat-app/") || path.endsWith(".wasm");

  /** Decided before respondWith is called, so it reads the request and nothing else. */
  function handles(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return false;
    }
    if (url.origin !== origin) return false;
    if (request.method === "POST") return url.pathname === ACCEPT_PATH;
    if (request.method !== "GET" || url.pathname.startsWith("/.well-known/thecord/")) return false;
    return request.mode === "navigate" || isBuildFile(url.pathname);
  }

  async function onFetch(request) {
    const url = new URL(request.url);
    if (url.origin !== origin) return null;
    if (request.method === "POST" && url.pathname === ACCEPT_PATH) {
      let next = "/";
      try {
        next = safeNext((await request.formData()).get("next"));
      } catch {
        // a body that is not a form: back to the start
      }
      await accept();
      return Response.redirect(new URL(next, origin).href, 303);
    }
    if (request.method !== "GET") return null;
    if (url.pathname.startsWith("/.well-known/thecord/")) return null;
    if (request.mode === "navigate") return navigation(request, url);
    if (isBuildFile(url.pathname)) return guardedFile(request, url.pathname);
    return null;
  }

  async function onMessage(data, reply) {
    if (!data) return;
    if (data.type === STATUS) {
      const state = await evaluate();
      reply({ type: MESSAGE, state, ...(await pinInfo()) });
    } else if (data.type === ACCEPT) {
      await accept();
    }
  }

  return { pinFirst, evaluate, accept, handles, onFetch, onMessage, state: () => current };
}

if (typeof self !== "undefined" && typeof self.registration !== "undefined") {
  const guard = createBuildGuard({ caches: self.caches, fetch: self.fetch.bind(self), crypto: self.crypto, origin: self.location.origin, clients: self.clients });
  // No skipWaiting: a new worker file waits for the page to be closed, so the one that pinned the build answers until then
  self.addEventListener("install", (event) => {
    event.waitUntil(guard.evaluate().catch(() => undefined));
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
  });
  self.addEventListener("fetch", (event) => {
    if (!guard.handles(event.request)) return;
    event.respondWith(
      guard.onFetch(event.request).then(
        (response) => response ?? fetch(event.request),
        () => fetch(event.request),
      ),
    );
  });
  self.addEventListener("message", (event) => {
    event.waitUntil(guard.onMessage(event.data, (reply) => event.source && event.source.postMessage(reply)).catch(() => undefined));
  });
}

if (typeof module !== "undefined") module.exports = { createBuildGuard, MANIFEST_PATH, SIGNATURE_PATH, KEY_PATH, ACCEPT_PATH };
