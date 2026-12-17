// @vitest-environment node
// The chat origin in a real production build with Clerk switched on (docs/decisions/chat-origin.md): no page of the chat
// client references a file that holds Clerk's code, a server started from the build answers the chat host's pages under a
// policy with no Clerk host and puts `integrity` on every script it sends, and the build manifest written from the build is
// signed and checked. The build takes about half a minute and runs in a folder of its own (THECORD_BUILD_TEST_DIR).
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const dist = path.join(root, ".next-chat-build-test");
const out = mkdtempSync(path.join(os.tmpdir(), "chat-build-"));
const run = promisify(execFile);
const PORT = 3200 + Math.floor(Math.random() * 500);
const CHAT_HOST = "chat.thecord.konradsystems.se";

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
};
delete (env as Record<string, unknown>).AUTH_MODE;
delete (env as Record<string, unknown>).NEXT_PUBLIC_AUTH_MODE;

const touched = ["tsconfig.json", "next-env.d.ts"].map((file) => {
  const full = path.join(root, file);
  return { full, text: existsSync(full) ? readFileSync(full, "utf8") : null };
});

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
function get(pathname: string, host: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port: PORT, path: pathname, headers: { host } }, (response) => {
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
    await run(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "build"], { cwd: root, timeout: 280_000, maxBuffer: 64 * 1024 * 1024, env });
    // The manifest step the image build runs: the manifest, and the hashes Next puts on its scripts
    await run(process.execPath, [path.join(root, "scripts/build-manifest.mjs"), "--dist", dist, "--out", out, "--commit", "0123456789abcdef", "--sequence", "1700000000"], { cwd: root });
    server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "-p", String(PORT)], {
      cwd: root,
      env: { ...env, E2EE_ENABLED: "true", CHAT_ORIGIN: `https://${CHAT_HOST}`, AUTH_ALLOWED_ORIGINS: `https://thecord.konradsystems.se,https://${CHAT_HOST}`, BUILD_MANIFEST_DIR: out },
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
    rmSync(dist, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
    for (const { full, text } of touched) if (text !== null) writeFileSync(full, text);
  });

  it("references no file that holds Clerk's code from any page of the chat origin, while the main origin's pages do", () => {
    const manifests = walk(path.join(dist, "server/app")).filter((file) => file.endsWith("_client-reference-manifest.js"));
    const chat = manifests.filter((file) => file.includes(`${path.sep}chat-origin${path.sep}`));
    expect(chat.length).toBeGreaterThanOrEqual(15);
    for (const file of chat) {
      for (const [entry, files] of Object.entries(entries(file))) {
        // the main origin's missing page is an entry of every manifest, and the chat origin never renders it
        if (entry.endsWith("/global-not-found")) continue;
        expect(files.filter(holdsClerk), `${path.relative(dist, file)} -> ${entry}`).toEqual([]);
      }
    }
    // and the check can see Clerk when it is there
    const main = manifests.find((file) => file.endsWith(path.join("(site-sv)", "settings", "page_client-reference-manifest.js")))!;
    const layout = Object.entries(entries(main)).find(([entry]) => entry.endsWith("(site-sv)/layout"))!;
    expect(layout[1].some(holdsClerk)).toBe(true);
  });

  const chatPage = async (pathname: string) => {
    const response = await get(pathname, CHAT_HOST);
    return { response, html: response.body };
  };

  it("answers a page of the chat host with the chat policy and no Clerk in it or in any of its scripts", async () => {
    const { response, html } = await chatPage("/servers/1/2/3/4");
    expect(response.status).toBe(404);
    const csp = String(response.headers["content-security-policy"]);
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toMatch(/clerk|cloudflare/i);
    expect(response.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(response.headers["permissions-policy"]).toContain("microphone=(self)");

    const tags = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)];
    expect(tags.length).toBeGreaterThan(3);
    for (const [tag, src] of tags) {
      expect(tag, src).toContain('nonce="');
      const script = (await get(src, CHAT_HOST)).body;
      expect(script, src).not.toMatch(CLERK_CODE);
    }
    expect(html).not.toMatch(/clerk/i);
    expect(html).not.toMatch(/<script[^>]*src="https?:/);
  });

  it("gives the scripts Next writes the sha384 the manifest holds for them, and every script of the page is a file the manifest pins", async () => {
    const manifest = JSON.parse(readFileSync(path.join(out, "build-manifest.json"), "utf8"));
    const { html } = await chatPage("/servers/1/2/3/4");
    const tags = [...html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)[^"]*"[^>]*>/g)];
    // Next 16 writes `integrity` on the scripts that start the app and the ones it preloads, and not on the entry scripts of a
    // route, which it writes itself with no hash (docs/decisions/chat-origin.md); the worker's pin of the manifest covers all of them
    const withHash = tags.filter(([tag]) => /\bintegrity="/.test(tag));
    expect(withHash.length).toBeGreaterThanOrEqual(5);
    for (const [tag, src] of withHash) expect(manifest.files[src.slice(1)], src).toBe(/\bintegrity="([^"]+)"/.exec(tag)![1]);
    for (const [, src] of tags) expect(manifest.files[src.slice(1)], src).toMatch(/^sha384-/);
  });

  it("sends a chat page asked for on the main origin to the chat host, and the main origin's pages asked for on the chat host back", async () => {
    const main = await get("/servers/9?m=1", "thecord.konradsystems.se");
    expect(main.status).toBe(307);
    expect(main.headers.location).toBe(`https://${CHAT_HOST}/servers/9?m=1`);
    const back = await get("/om", CHAT_HOST);
    expect(back.headers.location).toBe("https://thecord.konradsystems.se/om");
    expect((await get("/chat-origin/servers", CHAT_HOST)).status).toBe(404);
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
    const verified = await run(process.execPath, [path.join(root, "scripts/verify-manifest.mjs"), "--origin", `http://127.0.0.1:${PORT}`, "--key", publicKey, "--dist", dist, "--public", path.join(root, "public")]);
    expect(verified.stdout).toContain("signature verifies");
    expect(verified.stdout).toContain("the build folder matches");
    expect(verified.stdout).toContain("the origin serves the manifest's files");
    const manifest = JSON.parse(readFileSync(path.join(out, "build-manifest.json"), "utf8"));
    expect(manifest.files["chat-sw.js"]).toMatch(/^sha384-/);
    expect(Object.keys(manifest.files).filter((name) => name.endsWith(".js") && name.startsWith("_next/static/")).length).toBeGreaterThan(10);
  });
});
