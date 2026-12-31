// @vitest-environment node
// The chat origin in a real production build with Clerk switched on (docs/decisions/chat-origin.md): a server started from the
// build answers every chat address on the chat host with the bytes of public/chat-shell.html (status 404 for an address that is
// none of the chat pages), under a policy with no Clerk host and no nonce, and the build manifest written from the build, which
// lists the shell and the bundle, is signed and checked. The build takes about half a minute and runs in a folder of its own (THECORD_BUILD_TEST_DIR).
import { createSign, generateKeyPairSync } from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { promisify } from "node:util";
import { removeTestBuildGlobs } from "./build-test-tsconfig";
import { signChatSession } from "@/lib/chat-session";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const dist = path.join(root, ".next-chat-build-test");
const out = mkdtempSync(path.join(os.tmpdir(), "chat-build-"));
const run = promisify(execFile);
const shellFile = path.join(root, "public/chat-shell.html");
const PORT = 3200 + Math.floor(Math.random() * 500);
const CHAT_HOST = "chat.thecord.konradsystems.se";
const MAIN_HOST = "thecord.konradsystems.se";
// A session the built server accepts without the real Clerk: a token signed with a key pair made here, whose public half a small
// server of this test answers as Clerk's key list (the built server is pointed at it with CLERK_API_URL), for the main host, and the
// chat origin's own signed cookie for the chat host
process.env.TWO_FACTOR_KEY = Buffer.alloc(32, 7).toString("base64");
const jwtKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS_PORT = PORT + 600;
const JWKS = JSON.stringify({ keys: [{ ...jwtKeys.publicKey.export({ format: "jwk" }), kid: "ins_test", alg: "RS256", use: "sig" }] });
let keyServer: http.Server | undefined;

/** What only Clerk's own client code contains; the privacy text mentions Clerk's names, so only code is searched for. */
const CLERK_CODE = /ClerkNextOptionsCtx|ClerkRuntimeError|@clerk\/(nextjs|shared)|clerkJSUrl/;

const env = {
  ...process.env,
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
  THECORD_BUILD_TEST_DIR: ".next-chat-build-test",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_live_${Buffer.from("clerk.example.test$").toString("base64")}`,
  CLERK_SECRET_KEY: "sk_live_not_a_key",
  DATABASE_URL: "postgresql://build:build@localhost:5432/build",
  DIRECT_URL: "postgresql://build:build@localhost:5432/build",
  // A production process stops at start without it (src/instrumentation.ts), and the server below is one
  CALLER_HASH_KEY: "chat-build-test-caller-hash-key-0123456789",
  TWO_FACTOR_KEY: process.env.TWO_FACTOR_KEY,
};
delete (env as Record<string, unknown>).AUTH_MODE;
delete (env as Record<string, unknown>).NEXT_PUBLIC_AUTH_MODE;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : [file];
  });
}

/** For each page entry's client manifest: the chunk files its layouts and page reference, by entry. */
function entries(manifestFile: string): Record<string, string[]> {
  const context: Record<string, unknown> = {};
  context.globalThis = context;
  vm.runInNewContext(readFileSync(manifestFile, "utf8"), context);
  const manifest = Object.values(context.__RSC_MANIFEST as Record<string, { entryJSFiles: Record<string, string[]> }>)[0];
  return manifest.entryJSFiles;
}

/** A GET with the Host header of a chosen origin: fetch will not send one, and the server tells the origins apart by it. */
function get(pathname: string, host: string, cookie?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port: PORT, path: pathname, headers: cookie ? { host, cookie } : { host } }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
      })
      .on("error", reject);
  });
}

const holdsClerk = (file: string) => CLERK_CODE.test(readFileSync(path.join(dist, file), "utf8"));
let server: ChildProcess | undefined;

describe("the chat origin in a production build", () => {
  beforeAll(async () => {
    rmSync(dist, { recursive: true, force: true });
    // The first step of `pnpm run build`: the shell and the bundle the chat host answers with, in public/
    await run(process.execPath, [path.join(root, "scripts/build-chat-client.mjs")], { cwd: root, timeout: 120_000 });
    await run(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "build"], { cwd: root, timeout: 280_000, maxBuffer: 64 * 1024 * 1024, env });
    // The manifest step the image build runs: the manifest, and the hashes Next puts on its scripts
    await run(process.execPath, [path.join(root, "scripts/build-manifest.mjs"), "--dist", dist, "--out", out, "--commit", "0123456789abcdef", "--sequence", "1700000000"], { cwd: root });
    keyServer = http.createServer((_request, response) => response.writeHead(200, { "content-type": "application/json" }).end(JWKS)).listen(JWKS_PORT, "127.0.0.1");
    server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "-p", String(PORT)], {
      cwd: root,
      env: { ...env, E2EE_ENABLED: "true", CHAT_ORIGIN: `https://${CHAT_HOST}`, AUTH_ALLOWED_ORIGINS: `https://thecord.konradsystems.se,https://${CHAT_HOST}`, BUILD_MANIFEST_DIR: out, CLERK_API_URL: `http://127.0.0.1:${JWKS_PORT}` },
      stdio: "ignore",
    });
    for (let i = 0; i < 100; i++) {
      if (await fetch(`http://127.0.0.1:${PORT}/chat-sw.js`).then((r) => r.ok, () => false)) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("the server did not start");
  }, 400_000);

  afterAll(() => {
    server?.kill();
    keyServer?.close();
    rmSync(dist, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
    // The build adds the globs of its folder to tsconfig.json; they are taken out again
    removeTestBuildGlobs(root);
  });

  it("has no page of the chat origin in the Next tree, while the main origin's pages hold Clerk", () => {
    const manifests = walk(path.join(dist, "server/app")).filter((file) => file.endsWith("_client-reference-manifest.js"));
    expect(manifests.filter((file) => file.includes(`${path.sep}chat-origin${path.sep}`))).toEqual([]);
    // and the check can see Clerk when it is there
    const main = manifests.find((file) => file.endsWith(path.join("(site-sv)", "settings", "page_client-reference-manifest.js")))!;
    const layout = Object.entries(entries(main)).find(([entry]) => entry.endsWith("(site-sv)/layout"))!;
    expect(layout[1].some(holdsClerk)).toBe(true);
  });

  // Every address of a chat page in both languages, the one a real page has and the ones that are none
  const known = ["/servers", "/servers/1", "/servers/1/2", "/servers/1/2?m=3", "/servers/1/settings", "/meddelanden", "/meddelanden/7", "/en/servers", "/en/servers/1", "/en/servers/1/2", "/en/messages", "/en/messages/7"];
  const unknown = ["/servers/1/2/3/4", "/en/servers/1/2/3/4", "/meddelanden/7/8/9", "/en/messages/7/8/9"];
  const shellBytes = () => readFileSync(shellFile);

  it("answers each chat address in sv and en with the bytes of the fixed shell, and 404 with the same bytes for an unknown one", async () => {
    const shell = shellBytes().toString("utf8");
    expect(shell.length).toBeGreaterThan(100);
    for (const pathname of [...known, ...unknown]) {
      const { status, body } = await get(pathname, CHAT_HOST);
      expect(status, pathname).toBe(unknown.includes(pathname) ? 404 : 200);
      expect(body === shell, pathname).toBe(true);
    }
  });

  it("serves the shell under a policy with no Clerk, no nonce and no inline script, and the shell holds none", async () => {
    const response = await get("/servers/1", CHAT_HOST);
    const csp = String(response.headers["content-security-policy"]);
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toMatch(/clerk|cloudflare|nonce/i);
    expect(/script-src ([^;]*)/.exec(csp)![1]).not.toContain("unsafe-inline");
    expect(response.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(response.headers["permissions-policy"]).toContain("microphone=(self)");
    const scripts = [...response.body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    // The choice of light or dark, and the app
    expect(scripts).toHaveLength(2);
    for (const [, attributes, inline] of scripts) {
      expect(attributes).toMatch(/\bsrc="\/chat-app\//);
      expect(attributes).not.toContain("nonce");
      expect(inline).toBe("");
    }
    expect(response.body).not.toMatch(/clerk/i);
  });

  it("serves the shell and its bundle as files of the chat origin, the same bytes as on disk, and pins them in the manifest", async () => {
    const manifest = JSON.parse(readFileSync(path.join(out, "build-manifest.json"), "utf8"));
    expect(manifest.files["chat-shell.html"]).toMatch(/^sha384-/);
    const direct = await get("/chat-shell.html", CHAT_HOST);
    expect(direct.status).toBe(200);
    expect(direct.headers.location).toBeUndefined();
    expect(direct.body === shellBytes().toString("utf8")).toBe(true);
    const tags = [...direct.body.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="(\/chat-app\/[^"]+)"[^>]*>/g)];
    expect(tags.length).toBeGreaterThanOrEqual(2);
    for (const [, src] of tags) {
      const file = await get(src, CHAT_HOST);
      expect(file.status, src).toBe(200);
      expect(file.headers.location, src).toBeUndefined();
      expect(manifest.files[src.slice(1)], src).toMatch(/^sha384-/);
    }
  });

  it("sends a chat page asked for on the main origin to the chat host, and the main origin's pages asked for on the chat host back", async () => {
    const main = await get("/servers/9?m=1", "thecord.konradsystems.se");
    expect(main.status).toBe(307);
    expect(main.headers.location).toBe(`https://${CHAT_HOST}/servers/9?m=1`);
    const back = await get("/om", CHAT_HOST);
    expect(back.headers.location).toBe("https://thecord.konradsystems.se/om");
  });

  it("serves the worker with its own narrow policy and the whole origin as its scope", async () => {
    const response = await get("/chat-sw.js", CHAT_HOST);
    expect(response.headers["service-worker-allowed"]).toBe("/");
    expect(response.headers["content-security-policy"]).toBe("default-src 'none'; connect-src 'self'");
    expect(response.headers["cache-control"]).toBe("no-cache");
  });

  it("publishes a manifest of the build that lists the worker and every script, and that verifies once signed", async () => {
    const keyFile = path.join(out, "owner.pem");
    const { stdout } = await run(process.execPath, [path.join(root, "scripts/manifest-keygen.mjs"), keyFile]);
    const publicKey = /public key: (\S+)/.exec(stdout)![1];
    await run(process.execPath, [path.join(root, "scripts/sign-manifest.mjs"), "--manifest", path.join(out, "build-manifest.json"), "--key", keyFile]);
    const verified = await run(process.execPath, [path.join(root, "scripts/verify-manifest.mjs"), "--origin", `http://127.0.0.1:${PORT}`, "--key", publicKey, "--dist", dist, "--public", path.join(root, "public"), "--skip-log"]);
    expect(verified.stdout).toContain("signature verifies");
    expect(verified.stdout).toContain("the build folder matches");
    expect(verified.stdout).toContain("the origin serves the manifest's files");
    const manifest = JSON.parse(readFileSync(path.join(out, "build-manifest.json"), "utf8"));
    expect(manifest.files["chat-sw.js"]).toMatch(/^sha384-/);
    expect(Object.keys(manifest.files).filter((name) => name.endsWith(".js") && name.startsWith("_next/static/")).length).toBeGreaterThan(10);
  });

  // The browser's id cookie on the wire: the answer carries two lines for it, the one with the id and the Domain first, the removal of the
  // host-only copy second. Next's response and Clerk's proxy both parse and rewrite Set-Cookie, so this is read off a real server.
  describe("the browser id cookie from the built server", () => {
    const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    function sessionToken(): string {
      const now = Math.floor(Date.now() / 1000);
      const head = b64({ alg: "RS256", typ: "JWT", kid: "ins_test" });
      const claims = b64({ sub: "user_cookie_test", sid: "sess_cookie_test", azp: `https://${MAIN_HOST}`, iat: now - 5, nbf: now - 5, exp: now + 3600, iss: "https://clerk.example.test" });
      const signature = createSign("RSA-SHA256").update(`${head}.${claims}`).sign(jwtKeys.privateKey).toString("base64url");
      return `${head}.${claims}.${signature}`;
    }
    const signedIn = (host: string) =>
      host === CHAT_HOST
        ? `thecord_chat=${signChatSession({ clerkId: "user_cookie_test", sessionId: "sess_cookie_test" })}`
        : `__session=${sessionToken()}; __client_uat=${Math.floor(Date.now() / 1000) - 60}`;
    const OLD = "d".repeat(32);
    const idLines = (headers: http.IncomingHttpHeaders) => (headers["set-cookie"] ?? []).filter((line) => line.startsWith("tc_browser="));
    // A page, an API route and the chat shell on each host (the shell is a file of both; the main host sends the chat pages away)
    const targets: Array<[string, string]> = [
      [MAIN_HOST, "/"],
      [MAIN_HOST, "/api/health"],
      [MAIN_HOST, "/chat-shell.html"],
      [CHAT_HOST, "/api/chat/me"],
      [CHAT_HOST, "/servers"],
      [CHAT_HOST, "/chat-shell.html"],
    ];

    for (const [host, pathname] of targets) {
      it(`${host}${pathname}: two lines, the id with the Domain first and the removal second, and the old id kept`, async () => {
        const fresh = idLines((await get(pathname, host, signedIn(host))).headers);
        expect(fresh).toHaveLength(2);
        expect(fresh[0]).toMatch(/^tc_browser=[0-9a-f]{32};/);
        expect(fresh[0]).toMatch(/Domain=thecord\.konradsystems\.se/i);
        expect(fresh[0]).toMatch(/HttpOnly/i);
        expect(fresh[0]).toMatch(/Secure/i);
        expect(fresh[0]).toMatch(/SameSite=lax/i);
        expect(fresh[0]).toMatch(/Max-Age=34560000/);
        expect(fresh[1]).toMatch(/^tc_browser=;/);
        expect(fresh[1]).toMatch(/Max-Age=0/);
        expect(fresh[1]).not.toMatch(/Domain/i);
        const kept = idLines((await get(pathname, host, `${signedIn(host)}; tc_browser=${OLD}`)).headers);
        expect(kept).toHaveLength(2);
        expect(kept[0]).toMatch(new RegExp(`^tc_browser=${OLD};`));
        expect(kept[0]).toMatch(/Domain=thecord\.konradsystems\.se/i);
        expect(kept[1]).toMatch(/^tc_browser=;.*Max-Age=0/);
      });

      it(`${host}${pathname}: a visitor without a session gets none`, async () => {
        const answer = await get(pathname, host);
        expect(idLines(answer.headers)).toEqual([]);
      });
    }
  });
});
