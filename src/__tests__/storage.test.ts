import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { storageAllowlist } from "@/site/storage";
import { dictionary } from "@/i18n/dictionary";

const srcDir = path.resolve(__dirname, "..");
// The chat origin's service worker is plain JavaScript served from public/ (it opens the two build caches there)
const workerFiles = [path.resolve(srcDir, "..", "public", "chat-sw.js")];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

type Use = { file: string; where: string; key: string | null };

/** Every place the code touches a cookie or browser storage, with the key when it is a plain literal. */
function findUses(): Use[] {
  const uses: Use[] = [];
  for (const file of [...sourceFiles(srcDir), ...workerFiles]) {
    const rel = path.relative(srcDir, file);
    if (rel === path.join("site", "storage.ts")) continue;
    const text = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const store of ["localStorage", "sessionStorage"]) {
      for (const m of text.matchAll(new RegExp(`${store}\\s*(?:\\.\\s*(\\w+)\\s*\\(\\s*(["'\`])([^"'\`]*)\\2|[^.\\w])`, "g"))) {
        uses.push({ file: rel, where: store, key: m[3] ?? null });
      }
    }
    for (const m of text.matchAll(/document\.cookie\s*=\s*(["'`])\s*([\w-]+)=/g)) {
      uses.push({ file: rel, where: "cookie", key: m[2] });
    }
    const cookieAssignments = text.match(/document\.cookie\s*=/g)?.length ?? 0;
    const literalAssignments = text.match(/document\.cookie\s*=\s*(["'`])\s*[\w-]+=/g)?.length ?? 0;
    for (let i = literalAssignments; i < cookieAssignments; i++) uses.push({ file: rel, where: "cookie", key: null });
    for (const m of text.matchAll(/cookies(?:\(\))?\)?\s*\.set\(\s*(?:(["'`])([^"'`]*)\1)?/g)) {
      uses.push({ file: rel, where: "cookie", key: m[2] ?? null });
    }
    for (const m of text.matchAll(/indexedDB\s*\.\s*open\(\s*(?:(["'`])([^"'`]*)\1)?/g)) {
      uses.push({ file: rel, where: "indexedDB", key: m[2] ?? null });
    }
    // The Cache API: caches.open("name"), or caches.open(NAME) where NAME is a constant of the file named like a cache
    for (const m of text.matchAll(/caches\s*\.\s*open\(\s*(?:(["'`])([^"'`]*)\1)?/g)) {
      if (m[2] !== undefined) {
        uses.push({ file: rel, where: "cacheStorage", key: m[2] });
        continue;
      }
      const names = [...text.matchAll(/(?:const|let|var)\s+\w*CACHE\w*\s*=\s*(["'`])([^"'`]*)\1/g)].map((c) => c[2]);
      if (names.length === 0) uses.push({ file: rel, where: "cacheStorage", key: null });
      for (const key of names) uses.push({ file: rel, where: "cacheStorage", key });
    }
    if (/indexedDB/.test(text) && !/indexedDB\s*\.\s*open\(/.test(text)) {
      uses.push({ file: rel, where: "indexedDB", key: null });
    }
  }
  return uses;
}

describe("cookies and browser storage", () => {
  const uses = findUses();

  it("finds the uses TheCord has today", () => {
    expect(uses.map((u) => u.key)).toEqual(expect.arrayContaining(["debug-mode", "demo_user"]));
  });

  it("finds the two caches the chat origin's service worker opens", () => {
    const caches = uses.filter((u) => u.where === "cacheStorage").map((u) => u.key);
    expect(caches.sort()).toEqual(["thecord-build-files", "thecord-build-pin"]);
  });

  it("sets only keys that are on the allowlist, in the place the allowlist names", () => {
    const unlisted = uses.filter(
      (u) => !storageAllowlist.some((e) => e.key === u.key && e.where === u.where),
    );
    expect(unlisted, "add the key to src/site/storage.ts (a non-essential one needs consent and a privacy policy line first)").toEqual([]);
  });

  it("gives every allowlist entry a purpose and has no unused entry", () => {
    for (const entry of storageAllowlist) {
      expect(entry.purpose.length).toBeGreaterThan(10);
      expect(uses.some((u) => u.key === entry.key && u.where === entry.where), entry.key).toBe(true);
    }
  });

  it("has no non-essential entry, so no consent banner is needed", () => {
    expect(storageAllowlist.filter((e) => !e.essential)).toEqual([]);
  });

  it("matches the privacy policy's Cookies section in both languages", () => {
    const listed = storageAllowlist.map((e) => e.key);
    for (const lang of ["en", "sv"] as const) {
      const section = dictionary[lang].privacy.sections.find((s) => JSON.stringify(s).includes("__client_uat"));
      expect(section, lang).toBeDefined();
      const text = JSON.stringify(section);
      const named = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
      const clerk = named.filter((n) => n.startsWith("__"));
      for (const entry of storageAllowlist) {
        expect(text.includes(`\`${entry.key}\``), `${lang}: ${entry.key}`).toBe(entry.inProduction);
      }
      const ours = named.filter((n) => !clerk.includes(n));
      expect(ours.sort()).toEqual(storageAllowlist.filter((e) => e.inProduction).map((e) => e.key).sort());
      expect(listed.length).toBeGreaterThan(0);
    }
  });
});
