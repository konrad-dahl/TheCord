// @vitest-environment node
// The server's own stop (src/lib/build-stop.ts): the client files against the signed manifest, the gap between a deploy and its
// signature, the swap, the answers it gives, and the proxy that stops the chat origin only.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest, type NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS, currentBuildStop, evaluateBuild, refreshBuildStop, resetBuildStop, type BuildStopOptions } from "@/lib/build-stop";
import { stopFileResponse, stopResponse, STOP_CSP } from "@/lib/build-stop-page";
// @ts-expect-error plain scripts
import { canonicalManifest, collectFiles, generateKeyPair, signManifest } from "../../scripts/lib/manifest.mjs";
// @ts-expect-error plain scripts
import { TestRekorLog } from "../../scripts/lib/rekor-test-log.mjs";
// @ts-expect-error plain scripts
import outsideLimits from "../../scripts/lib/outside-limits.json";

vi.mock("@/lib/session-proxy", () => ({
  createSessionProxy: () => ({
    withMiddleware: (handler: (request: NextRequest, event: unknown, session: { signedIn: boolean }) => Response) => (request: NextRequest) => handler(request, {}, { signedIn: false }),
  }),
}));

const MIN = 60_000;
const owner = generateKeyPair();
const log = new TestRekorLog();
let root: string;
let options: BuildStopOptions;
let manifestText: string;

const put = (file: string, body: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
};
const ageManifest = (minutes: number, now: number) => {
  const when = new Date(now - minutes * MIN);
  utimesSync(path.join(options.publishedDir, "build-manifest.json"), when, when);
};
const sign = (text = manifestText, key = owner) => {
  put(path.join(options.publishedDir, "build-manifest.sig"), signManifest(text, key.privateKeyPem) + "\n");
  put(path.join(options.publishedDir, "build-log.json"), JSON.stringify(log.recordManifest(text, key.privateKeyPem, key.publicKeyBase64)));
};

/** A built server in a folder: public/, the static folder, the manifest the image holds and the folder the deploy publishes into. */
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "build-stop-"));
  const publicDir = path.join(root, "public");
  const staticDir = path.join(root, ".next/static");
  put(path.join(staticDir, "chunks/a.js"), "console.log('a')");
  put(path.join(staticDir, "chunks/b.css"), "body{margin:0}");
  put(path.join(publicDir, "chat-shell.html"), "<!doctype html><div id=root></div>");
  put(path.join(publicDir, "file.svg"), "<svg/>");
  copyFileSync(path.join(__dirname, "../../public/chat-sw.js"), path.join(publicDir, "chat-sw.js"));
  manifestText = canonicalManifest({ commit: "a".repeat(40), sequence: 1_700_000_000, files: collectFiles({ distDir: path.join(root, ".next"), publicDir }) });
  put(path.join(root, "build-manifest/build-manifest.json"), manifestText);
  put(path.join(root, "published/build-manifest.json"), manifestText);
  options = { publishedDir: path.join(root, "published"), ownManifestFile: path.join(root, "build-manifest/build-manifest.json"), publicDir, staticDir, key: owner.publicKeyBase64, rekorKey: log.publicKeyBase64, requireManifest: true };
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  resetBuildStop();
  vi.restoreAllMocks();
});

describe("the files against the signed manifest", () => {
  it("is ok for a signed and logged build whose every file is as the manifest says", async () => {
    sign();
    const state = await evaluateBuild(options);
    expect(state).toMatchObject({ status: "ok", commit: "a".repeat(40), sequence: 1_700_000_000 });
  });

  it("stops for one changed byte in a script of the build, and names the file", async () => {
    sign();
    put(path.join(options.staticDir, "chunks/a.js"), "console.log('b')");
    const state = await evaluateBuild(options);
    expect(state).toMatchObject({ status: "stopped", reason: "files_differ" });
    expect((state as { detail: string }).detail).toContain("_next/static/chunks/a.js (changed)");
  });

  it("stops for one changed byte in a file of public/, the worker included, a removed file and an added one", async () => {
    sign();
    const worker = path.join(options.publicDir, "chat-sw.js");
    const original = readFileSync(worker);
    writeFileSync(worker, Buffer.concat([original, Buffer.from(" ")]));
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", reason: "files_differ", detail: expect.stringContaining("chat-sw.js (changed)") });
    writeFileSync(worker, original);
    expect(await evaluateBuild(options)).toMatchObject({ status: "ok" });
    unlinkSync(path.join(options.publicDir, "file.svg"));
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", detail: expect.stringContaining("file.svg (missing)") });
    put(path.join(options.publicDir, "file.svg"), "<svg/>");
    put(path.join(options.publicDir, "extra.js"), "steal()");
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", detail: expect.stringContaining("extra.js (not in the manifest)") });
  });

  it("comes back by itself when the files match again, and keeps the time it first stopped", async () => {
    sign();
    const env = { E2EE_ENABLED: "true", CHAT_ORIGIN: "https://chat.example.test" };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const file = path.join(options.staticDir, "chunks/a.js");
    const good = readFileSync(file);
    expect(await refreshBuildStop(env, options)).toMatchObject({ status: "ok" });
    writeFileSync(file, "x" + good.toString());
    const first = (await refreshBuildStop(env, options)) as { status: string; since: number };
    expect(first.status).toBe("stopped");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = (await refreshBuildStop(env, options)) as { status: string; since: number };
    expect(second.since).toBe(first.since);
    writeFileSync(file, good);
    expect(await refreshBuildStop(env, options)).toMatchObject({ status: "ok" });
    expect(await currentBuildStop(env)).toMatchObject({ status: "ok" });
  });

  it("makes no request at all: GitHub, Rekor or the network being down changes nothing", async () => {
    sign();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    expect(await evaluateBuild(options)).toMatchObject({ status: "ok" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("the signature", () => {
  it("stops for a signature of another key, and for the signature of an earlier manifest", async () => {
    sign(manifestText, generateKeyPair());
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", reason: "signature_invalid" });
    sign("an earlier manifest\n");
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", reason: "signature_invalid" });
  });

  it("stops for a signature with no entry in the public log, or an entry for another build", async () => {
    sign();
    unlinkSync(path.join(options.publishedDir, "build-log.json"));
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", reason: "not_in_log" });
    put(path.join(options.publishedDir, "build-log.json"), JSON.stringify(log.recordManifest("another manifest\n", owner.privateKeyPem, owner.publicKeyBase64)));
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", reason: "not_in_log" });
  });
});

describe("between a deploy and its signature", () => {
  const now = Date.now();

  it("serves while the new build waits for its signature, with the minutes it has left", async () => {
    ageManifest(3, now);
    const state = await evaluateBuild({ ...options, now });
    expect(state).toMatchObject({ status: "pending", why: "unsigned", minutesLeft: LIMITS.unsignedMinutes - 3 });
  });

  it("still serves one minute before the limit and stops one minute after it", async () => {
    ageManifest(LIMITS.unsignedMinutes - 1, now);
    expect(await evaluateBuild({ ...options, now })).toMatchObject({ status: "pending" });
    ageManifest(LIMITS.unsignedMinutes + 1, now);
    const state = await evaluateBuild({ ...options, now });
    expect(state).toMatchObject({ status: "stopped", reason: "unsigned_too_long" });
  });

  it("takes the signature when it arrives, and counts the limit from the manifest's own time, which a restart does not change", async () => {
    ageManifest(LIMITS.unsignedMinutes + 5, now);
    expect(await evaluateBuild({ ...options, now })).toMatchObject({ status: "stopped" });
    sign();
    expect(await evaluateBuild({ ...options, now })).toMatchObject({ status: "ok" });
  });

  it("still stops a build whose files were changed, inside the limit, and a limit that the watcher shares", async () => {
    ageManifest(1, now);
    put(path.join(options.staticDir, "chunks/a.js"), "evil");
    expect(await evaluateBuild({ ...options, now })).toMatchObject({ status: "stopped", reason: "files_differ" });
    expect(LIMITS).toEqual(outsideLimits);
  });

  it("serves the old container while the deploy has published the new manifest and not yet swapped, for the swap limit", async () => {
    const next = canonicalManifest({ commit: "b".repeat(40), sequence: 1_700_000_100, files: {} });
    put(path.join(options.publishedDir, "build-manifest.json"), next);
    ageManifest(LIMITS.swapMinutes - 2, now);
    expect(await evaluateBuild({ ...options, now })).toMatchObject({ status: "pending", why: "transition" });
    ageManifest(LIMITS.swapMinutes + 1, now);
    expect(await evaluateBuild({ ...options, now })).toMatchObject({ status: "stopped", reason: "transition_too_long" });
  });
});

describe("a build with no manifest, and one that is not one", () => {
  it("stops in production when the manifest is not there, and has nothing to compare in development", async () => {
    rmSync(path.join(options.publishedDir, "build-manifest.json"));
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", reason: "manifest_missing" });
    expect(await evaluateBuild({ ...options, requireManifest: false })).toMatchObject({ status: "off" });
  });

  it("stops for a manifest that is not JSON or holds no files, and when the folders cannot be read", async () => {
    put(path.join(options.publishedDir, "build-manifest.json"), "not json");
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped", reason: "manifest_unreadable" });
    put(path.join(options.publishedDir, "build-manifest.json"), manifestText);
    rmSync(options.staticDir, { recursive: true });
    await expect(evaluateBuild(options)).rejects.toThrow();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env = { E2EE_ENABLED: "true", CHAT_ORIGIN: "https://chat.example.test" };
    expect(await refreshBuildStop(env, options)).toMatchObject({ status: "stopped", reason: "manifest_unreadable" });
  });

  it("is off while the owner's stop-off file is in the published folder, and stops again when it is taken away", async () => {
    put(path.join(options.staticDir, "chunks/a.js"), "evil");
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped" });
    put(path.join(options.publishedDir, "stop-off"), "");
    expect(await evaluateBuild(options)).toMatchObject({ status: "off" });
    unlinkSync(path.join(options.publishedDir, "stop-off"));
    expect(await evaluateBuild(options)).toMatchObject({ status: "stopped" });
  });

  it("is off when the chat origin is not on", async () => {
    expect(await refreshBuildStop({}, options)).toMatchObject({ status: "off" });
  });
});

describe("what the server answers while it is stopped", () => {
  const state = { status: "stopped", checkedAt: 1, reason: "files_differ", detail: "x", since: 1 } as const;

  it("answers a page with a 503 in Swedish and English, no script, a refresh every minute, the reason, and the way to the explanation", async () => {
    const response = stopResponse(state, "https://thecord.konradsystems.se");
    expect(response.status).toBe(503);
    expect(response.headers.get("x-chat-stopped")).toBe("files_differ");
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toBe(STOP_CSP);
    expect(STOP_CSP).not.toMatch(/script-src|unsafe-eval/);
    const body = await response.text();
    expect(body).not.toMatch(/<script/i);
    expect(body).toContain('<meta http-equiv="refresh" content="60">');
    expect(body).toContain("Chatten är pausad");
    expect(body).toContain("The chat is paused");
    expect(body).toContain("Inget du skrivit går förlorat");
    expect(body).toContain("Nothing you wrote is lost");
    expect(body).toContain("en eller flera filer skiljer sig från den signerade listan");
    expect(body).toContain("one or more files differ from the signed list");
    expect(body).toContain('href="https://thecord.konradsystems.se/kodkontroll"');
    expect(body).toContain('href="https://thecord.konradsystems.se/en/code-check"');
  });

  it("answers a script, style or worker file with a bare 503 that carries the same reason", async () => {
    const response = stopFileResponse(state);
    expect(response.status).toBe(503);
    expect(response.headers.get("x-chat-stopped")).toBe("files_differ");
    expect(response.headers.get("content-type")).toContain("text/plain");
  });
});

describe("the proxy while the server is stopped", () => {
  const CHAT = "https://chat.thecord.konradsystems.se";
  const MAIN = "https://thecord.konradsystems.se";
  const env = { E2EE_ENABLED: "true", CHAT_ORIGIN: CHAT };
  const ask = async (url: string, host: string, method = "GET") => {
    const { default: proxy } = await import("@/proxy");
    return (await proxy(new NextRequest(url, { method, headers: { host } }), {} as never)) as NextResponse;
  };

  async function stopTheServer() {
    sign();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    put(path.join(options.staticDir, "chunks/a.js"), "evil");
    expect(await refreshBuildStop(env, options)).toMatchObject({ status: "stopped" });
  }
  afterEach(() => vi.unstubAllEnvs());

  it("stops the chat origin's pages, its scripts, styles and worker, and nothing else", async () => {
    await stopTheServer();
    for (const pathname of ["/servers", "/servers/1/2", "/en/messages", "/chat-shell.html"]) {
      const response = await ask(`${CHAT}${pathname}`, "chat.thecord.konradsystems.se");
      expect(response.status, pathname).toBe(503);
      expect(response.headers.get("content-type"), pathname).toContain("text/html");
      expect(response.headers.get("x-chat-stopped")).toBe("files_differ");
    }
    for (const pathname of ["/_next/static/chunks/a.js", "/chat-app/assets/main.js", "/chat-sw.js"]) {
      const response = await ask(`${CHAT}${pathname}`, "chat.thecord.konradsystems.se");
      expect(response.status, pathname).toBe(503);
      expect(response.headers.get("content-type"), pathname).toContain("text/plain");
    }
    // the published manifest, the API and the main origin stay as they were
    const manifest = await ask(`${CHAT}/.well-known/thecord/build-manifest.json`, "chat.thecord.konradsystems.se");
    expect(manifest.status).not.toBe(503);
    const api = await ask(`${CHAT}/api/health`, "chat.thecord.konradsystems.se");
    expect(api.status).not.toBe(503);
    for (const pathname of ["/", "/om", "/_next/static/chunks/a.js", "/chat-sw.js", "/api/health"]) {
      const response = await ask(`${MAIN}${pathname}`, "thecord.konradsystems.se");
      expect(response.headers.get("x-chat-stopped"), pathname).toBeNull();
      expect(response.status, pathname).not.toBe(503);
    }
  });

  it("serves the chat origin again as soon as the state is ok", async () => {
    await stopTheServer();
    put(path.join(options.staticDir, "chunks/a.js"), "console.log('a')");
    expect(await refreshBuildStop(env, options)).toMatchObject({ status: "ok" });
    const response = await ask(`${CHAT}/servers/1`, "chat.thecord.konradsystems.se");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-rewrite")).toBe(`${CHAT}/chat-shell.html`);
    const file = await ask(`${CHAT}/_next/static/chunks/a.js`, "chat.thecord.konradsystems.se");
    expect(file.status).not.toBe(503);
  });

  it("lets the next static file and the worker through a proxy that ran only for the stop check, when nothing is stopped", async () => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const response = await ask(`${CHAT}/_next/static/chunks/a.js`, "chat.thecord.konradsystems.se");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});
