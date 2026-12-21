#!/usr/bin/env node
// Screenshots of the second-factor screens at desktop (1280 px) and phone (390 px) width, in both languages, from the real
// components (e2e/second-factor/page.tsx) under a Vite dev server.
//
//   node e2e/second-factor.mjs <out dir>
//
// Needs, outside the repository's dependencies:
//   PLAYWRIGHT_CORE   the folder that holds node_modules/playwright-core
//   CHROME_PATH       a Chrome or Chromium
import { createRequire } from "node:module";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const out = process.argv[2];
if (!out) throw new Error("usage: node e2e/second-factor.mjs <out dir>");
mkdirSync(out, { recursive: true });
const require = createRequire(process.env.PLAYWRIGHT_CORE ? join(process.env.PLAYWRIGHT_CORE, "noop.js") : import.meta.url);
const { chromium } = require("playwright-core");
const executablePath = process.env.CHROME_PATH;
if (!executablePath || !existsSync(executablePath)) throw new Error("Set CHROME_PATH to a Chrome or Chromium binary.");

const shims = join(root, "e2e/e2ee-channels/shims");
const server = await createServer({
  root: join(root, "e2e/second-factor"),
  configFile: false,
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^next\/navigation$/, replacement: join(shims, "navigation.ts") },
      { find: /^next\/link$/, replacement: join(shims, "link.tsx") },
      { find: /^next\/dynamic$/, replacement: join(root, "e2e/second-factor/dynamic.tsx") },
      { find: /^@prisma\/client$/, replacement: join(shims, "prisma-client.ts") },
      { find: /^@clerk\/nextjs$/, replacement: join(root, "e2e/second-factor/clerk.ts") },
      { find: /^@\//, replacement: `${join(root, "src")}/` },
    ],
  },
  define: { "process.env.NEXT_PUBLIC_AUTH_MODE": '"demo"', "process.env.NODE_ENV": '"development"' },
  css: { preprocessorOptions: { scss: { quietDeps: true, silenceDeprecations: ["import", "global-builtin", "mixed-decls"] } } },
  server: { port: 0, host: "127.0.0.1", hmr: false, watch: null, fs: { allow: [root] } },
  logLevel: "error",
});
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
const sizes = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };
const tag = process.env.SHOT_TAG ?? "shot";

async function open(context, query) {
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("  page error:", e.message.slice(0, 200)));
  page.on("console", (m) => (m.type() === "error" ? console.log("  console error:", m.text().slice(0, 200)) : undefined));
  await page.goto(`${base}/?${query}`);
  await page.waitForSelector("main");
  await page.evaluate(() => document.fonts.ready);
  return page;
}
const shot = async (page, name, size, lang) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(350); // the card's short settle
  await page.screenshot({ path: join(out, `${tag}-${name}-${lang}-${size}.png`), fullPage: !name.startsWith("dialog") });
};
const click = (page, text) => page.locator("button", { hasText: text }).first().click();

const steps = {
  verify: async () => undefined,
  "verify-both": async () => undefined,
  "verify-passkey": async () => undefined,
  "verify-error": async (page) => {
    await page.locator("input").first().fill("000000");
    await page.locator("form button[type=submit]").first().click();
    await page.waitForSelector(".inline-error");
  },
  "verify-typing": async (page) => {
    await page.locator("input").first().click();
    await page.keyboard.type("48291");
  },
  "verify-backup": async (page) => {
    await page.locator("button.sf-link").click();
    await page.keyboard.type("k3m9x-p2q7d");
  },
  impersonated: async () => undefined,
  enrol: async () => undefined,
  settings: async () => undefined,
  "settings-off": async () => undefined,
};

for (const lang of ["en", "sv"]) {
  for (const [size, viewport] of Object.entries(sizes)) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: size === "phone" ? 2 : 1 });
    const t = lang === "sv";
    for (const name of Object.keys(steps)) {
      const view = name.startsWith("verify-") && !["verify-both", "verify-passkey"].includes(name) ? "verify" : name;
      const page = await open(context, `view=${view}&lang=${lang}`);
      await steps[name](page);
      await shot(page, name, size, lang);
      await page.close();
    }
    // The set-up, step by step
    let page = await open(context, `view=enrol&lang=${lang}`);
    await click(page, t ? "Ställ in en autentiseringsapp" : "Set up an authenticator app");
    await page.waitForSelector(".factor-qr svg");
    await shot(page, "enrol-totp-scan", size, lang);
    await page.locator("input").first().fill("123456");
    await shot(page, "enrol-totp-filled", size, lang);
    await page.locator("form button[type=submit]").first().click();
    await page.waitForSelector(".factor-code-list");
    await shot(page, "enrol-totp-backup", size, lang);
    await page.close();
    // The passkey side of the set-up
    page = await open(context, `view=enrol&lang=${lang}`);
    await page.addInitScript(() => undefined);
    const tab = page.getByRole("tab").nth(1);
    if (await tab.count()) {
      await tab.click();
      await shot(page, "enrol-passkey", size, lang);
    }
    await page.close();
    // The ten-minute prompt
    for (const view of ["dialog", "dialog-both"]) {
      page = await open(context, `view=${view}&lang=${lang}`);
      await page.locator("#open-dialog").click();
      await page.waitForSelector("dialog[open]");
      await page.waitForTimeout(300);
      await shot(page, view, size, lang);
      if (view === "dialog") {
        await page.locator("dialog input").first().fill("000000");
        await page.locator("dialog form button[type=submit]").click();
        await page.waitForSelector("dialog .inline-error");
        await shot(page, "dialog-error", size, lang);
      }
      await page.close();
    }
    await context.close();
  }
}
await browser.close();
await server.close();
console.log("done");
