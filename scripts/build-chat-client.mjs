#!/usr/bin/env node
// Builds the chat client: one bundle with hashed file names under public/chat-app/, and the one fixed HTML shell that loads it,
// public/chat-shell.html (docs/decisions/chat-origin.md). The shell carries no inline script, so a service worker can pin it by hash
// like every other file; the two files are in the build manifest because scripts/lib/manifest.mjs walks public/.
//   node scripts/build-chat-client.mjs [--out public]
// The build reads nothing from the machine: no .env file, no config file, a fixed mode, and no time or path in any output, so two
// runs write the same bytes (scripts/reproduce-build.mjs relies on it).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { createHash } from "node:crypto";
import { integrityOf } from "./lib/manifest.mjs";

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.resolve(option("out", path.join(root, "public")));
const outDir = path.join(publicDir, "chat-app");
const shellFile = path.join(publicDir, "chat-shell.html");
const BASE = "/chat-app/";
const shims = path.join(root, "src/chat-client/shims");

const result = await build({
  root,
  configFile: false,
  envFile: false,
  mode: "production",
  base: BASE,
  logLevel: "warn",
  publicDir: false,
  plugins: [react()],
  resolve: {
    alias: [
      { find: "@", replacement: path.join(root, "src") },
      // The components are Next's; these stand in for the three modules of Next they import, so they run unchanged
      { find: /^next\/link$/, replacement: path.join(shims, "link.tsx") },
      { find: /^next\/navigation$/, replacement: path.join(shims, "navigation.ts") },
      { find: /^next\/dynamic$/, replacement: path.join(shims, "dynamic.tsx") },
      // The role enum, without the generated client's browser file (written after this build runs)
      { find: /^@prisma\/client$/, replacement: path.join(shims, "prisma-client.ts") },
      // The chat origin loads no Clerk code: the sign-out button's lazy Clerk version is left out, and the chat frame never draws it
      { find: /^\.\/ClerkSignOut$/, replacement: path.join(shims, "sign-out-stub.tsx") },
    ],
  },
  // Replaced as text, so the bundle is the same whatever the machine's environment holds. isDemoAuth is false in a production build,
  // and the plaintext routes of the shared components are left out (src/lib/encrypted-only.ts).
  define: { "process.env.NODE_ENV": JSON.stringify("production"), "process.env.NEXT_PUBLIC_AUTH_MODE": JSON.stringify(""), "process.env.THECORD_ENCRYPTED_ONLY": JSON.stringify("1") },
  worker: { format: "es" },
  build: {
    outDir,
    emptyOutDir: true,
    assetsDir: "assets",
    // Nothing is inlined as a data: address: the policy of the chat origin allows 'self' only, and every file must be one the worker can hash
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    sourcemap: false,
    minify: "esbuild",
    target: "es2022",
    reportCompressedSize: false,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: path.join(root, "src/chat-client/main.tsx"),
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});

const output = (Array.isArray(result) ? result : [result]).flatMap((one) => one.output);
const entry = output.find((file) => file.type === "chunk" && file.isEntry);
if (!entry) throw new Error("The chat client build has no entry chunk");
const styles = output.filter((file) => file.type === "asset" && file.fileName.endsWith(".css")).map((file) => file.fileName).sort();

const chunks = new Map(output.filter((file) => file.type === "chunk").map((file) => [file.fileName, file]));
/** The files the entry imports at once (not by import()), so the shell can preload them with their hashes. */
function staticImports(name, seen = new Set()) {
  for (const next of chunks.get(name)?.imports ?? []) {
    if (!seen.has(next)) {
      seen.add(next);
      staticImports(next, seen);
    }
  }
  return seen;
}
const preloads = [...staticImports(entry.fileName)].sort();

// The one script that runs before the page is drawn: it puts the person's choice of light or dark on <html> (src/chat-client/theme-boot.js)
const boot = readFileSync(path.join(root, "src/chat-client/theme-boot.js"));
const bootName = `assets/theme-${createHash("sha256").update(boot).digest("hex").slice(0, 8)}.js`;
writeFileSync(path.join(outDir, bootName), boot);

const hashed = (name) => `href="${BASE}${name}" integrity="${integrityOf(readFileSync(path.join(outDir, name)))}" crossorigin="anonymous"`;
const shell = [
  "<!doctype html>",
  '<html lang="sv">',
  "<head>",
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="robots" content="noindex, nofollow">',
  "<title>TheCord</title>",
  `<script src="${BASE}${bootName}" integrity="${integrityOf(boot)}" crossorigin="anonymous"></script>`,
  ...styles.map((name) => `<link rel="stylesheet" ${hashed(name)}>`),
  ...preloads.map((name) => `<link rel="modulepreload" ${hashed(name)}>`),
  `<script type="module" src="${BASE}${entry.fileName}" integrity="${integrityOf(readFileSync(path.join(outDir, entry.fileName)))}" crossorigin="anonymous"></script>`,
  "</head>",
  '<body class="layout-body">',
  '<div id="root"></div>',
  "<noscript>",
  '<p lang="sv">TheCord kräver JavaScript för att visa chatten.</p>',
  '<p lang="en">TheCord needs JavaScript to show the chat.</p>',
  "</noscript>",
  "</body>",
  "</html>",
  "",
].join("\n");

mkdirSync(publicDir, { recursive: true });
rmSync(shellFile, { force: true });
writeFileSync(shellFile, shell);
console.log(`chat client: ${output.length} files in ${path.relative(root, outDir) || outDir}, shell ${path.relative(root, shellFile) || shellFile}`);
