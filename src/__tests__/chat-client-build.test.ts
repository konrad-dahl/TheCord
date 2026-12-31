// @vitest-environment node
// The chat client's build (scripts/build-chat-client.mjs): two runs write the same bytes, the shell has no inline script and an
// integrity attribute that is the hash of each file it names, the Worker and the wasm of the e2ee client are built to hashed files,
// and the build manifest lists the shell and the bundle. It runs the real build, into a folder of its own.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error a plain ES module with no types
import * as lib from "../../scripts/lib/manifest.mjs";

const root = path.resolve(__dirname, "../..");
const tmp = mkdtempSync(path.join(os.tmpdir(), "chat-client-"));
const first = path.join(tmp, "first");
const second = path.join(tmp, "second");

function build(out: string) {
  execFileSync(process.execPath, [path.join(root, "scripts/build-chat-client.mjs"), "--out", out], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : [file];
  });
}

const bytes = (dir: string) => Object.fromEntries(walk(dir).map((file) => [path.relative(dir, file), readFileSync(file).toString("base64")]));

beforeAll(() => {
  mkdirSync(first, { recursive: true });
  build(first);
  build(second);
}, 120_000);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("the chat client build", () => {
  it("writes the same bytes on every run", () => {
    expect(bytes(second)).toEqual(bytes(first));
    expect(Object.keys(bytes(first)).length).toBeGreaterThan(5);
  });

  it("writes a shell with no inline script, a hash on every file it loads, and noindex", () => {
    const shell = readFileSync(path.join(first, "chat-shell.html"), "utf8");
    const scripts = [...shell.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
    // First the choice of light or dark, before anything is drawn, then the app
    expect(scripts).toHaveLength(2);
    expect(scripts[0][0]).toMatch(/^<script src="\/chat-app\/assets\/theme-[0-9a-f]{8}\.js" integrity="sha384-[^"]+" crossorigin="anonymous"><\/script>$/);
    expect(shell.indexOf(scripts[0][0])).toBeLessThan(shell.indexOf("<body"));
    expect(scripts[1][0]).toMatch(/^<script type="module" src="\/chat-app\/assets\/[^"]+\.js" integrity="sha384-[^"]+" crossorigin="anonymous"><\/script>$/);
    for (const [, inline] of scripts) expect(inline).toBe("");
    expect(shell).not.toMatch(/\son[a-z]+=|javascript:|<style/i);
    expect(shell).toMatch(/<meta name="robots" content="noindex, nofollow">/);
    expect(shell).toMatch(/<noscript>[\s\S]+<\/noscript>/);
    const tags = [...shell.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="(\/chat-app\/[^"]+)"[^>]*integrity="([^"]+)"/g)];
    expect(tags.length).toBeGreaterThanOrEqual(2);
    for (const [, url, integrity] of tags) expect(integrity).toBe(lib.integrityOf(readFileSync(path.join(first, url.slice(1)))));
  });

  it("builds the e2ee Worker and the OpenMLS wasm to hashed files, and the fonts as plain font-face", () => {
    const files = Object.keys(bytes(first)).filter((name) => name.startsWith("chat-app/assets/"));
    const names = files.map((name) => path.basename(name));
    const worker = names.find((name) => /^worker-[\w-]+\.js$/.test(name));
    const wasm = names.find((name) => /^mls_bg-[\w-]+\.wasm$/.test(name));
    expect(worker).toBeTruthy();
    expect(wasm).toBeTruthy();
    expect(names.filter((name) => name.endsWith(".woff2"))).toHaveLength(2);
    const client = readFileSync(path.join(first, "chat-app/assets", names.find((name) => /^client-/.test(name)) ?? ""), "utf8");
    expect(client).toContain(`new Worker(new URL("/chat-app/assets/${worker}",import.meta.url),{type:"module"})`);
    expect(readFileSync(path.join(first, "chat-app/assets", worker ?? ""), "utf8")).toContain(`/chat-app/assets/${wasm}`);
    const css = readFileSync(path.join(first, "chat-app/assets", names.find((name) => name.endsWith(".css")) ?? ""), "utf8");
    expect(css).toMatch(/@font-face\{font-family:Schibsted Grotesk;src:url\(\/chat-app\/assets\/SchibstedGrotesk-[\w-]+\.woff2\)/);
    expect(css).toMatch(/--font-schibsted:\s*"Schibsted Grotesk"/);
  });

  it("puts nothing of Next in the bundle and nothing from the machine's environment", () => {
    for (const file of walk(path.join(first, "chat-app/assets")).filter((name) => name.endsWith(".js"))) {
      const text = readFileSync(file, "utf8");
      expect(text).not.toMatch(/process\.env/);
      expect(text).not.toMatch(/__next|next\/dist/);
    }
  });

  it("holds no code that sends a readable message, edit, reaction, file or search: the plaintext routes are left out of the bundle", () => {
    const text = walk(path.join(first, "chat-app/assets")).filter((name) => name.endsWith(".js")).map((file) => readFileSync(file, "utf8")).join("\n");
    // The bodies of a plaintext message, an edit and a reaction, and the upload of a file as it was picked
    expect(text).not.toMatch(/attachmentIds/);
    expect(text).not.toMatch(/JSON\.stringify\(\{(?:clientId|content|emoji)\b/);
    expect(text).not.toMatch(/XMLHttpRequest/);
    // No query leaves for a server to answer
    expect(text).not.toMatch(/new URLSearchParams\(\{\s*q:/);
    expect(text).not.toMatch(/\/search[?`"']/);
    expect(text).not.toMatch(/THECORD_ENCRYPTED_ONLY/);
  });

  it("holds no Clerk code and no import it cannot resolve: the chat origin loads no third-party script, and every file of the bundle exists", () => {
    const assets = path.join(first, "chat-app/assets");
    const names = readdirSync(assets);
    expect(names.filter((name) => /clerk/i.test(name))).toEqual([]);
    for (const name of names.filter((file) => file.endsWith(".js"))) {
      const text = readFileSync(path.join(assets, name), "utf8");
      expect(text, name).not.toMatch(/@clerk\/|\.prisma\/client|next\/dist/);
      // every static import and import() of the bundle names a file that was written
      for (const [, file] of text.matchAll(/(?:from|import\()\s*["']\.\/([^"']+)["']/g)) expect(names, `${name} imports ${file}`).toContain(file);
    }
  });

  it("is listed in the build manifest, with the shell and every file of the bundle", () => {
    const dist = path.join(tmp, "dist");
    mkdirSync(path.join(dist, "static"), { recursive: true });
    const files = lib.collectFiles({ distDir: dist, publicDir: first }) as Record<string, string>;
    expect(files["chat-shell.html"]).toBe(lib.integrityOf(readFileSync(path.join(first, "chat-shell.html"))));
    const listed = Object.keys(files).filter((name) => name.startsWith("chat-app/assets/"));
    expect(listed.length).toBe(walk(path.join(first, "chat-app")).length);
  });
});
