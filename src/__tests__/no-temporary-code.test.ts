// @vitest-environment node
// A look-at-the-pages workaround once rode into production: a `tmp-` file that replaced Web Crypto calls inside the encryption
// worker. What the app ships carries no temporary files and never replaces the browser's own cryptography.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "..");

const shipped = (readdirSync(SRC, { recursive: true, encoding: "utf8" }) as string[]).filter((file) => /\.(ts|tsx|js|mjs)$/.test(file) && !file.startsWith("__tests__"));

describe("shipped source", () => {
  it("holds no temporary files", () => {
    expect(shipped.filter((file) => /^(tmp|temp)[-_.]/i.test(path.basename(file)))).toEqual([]);
  });

  it("never replaces the browser's cryptography", () => {
    const patches = /getPrototypeOf\(\s*(globalThis\.|self\.|window\.)?crypto\.subtle|SubtleCrypto\.prototype|crypto\.subtle\.\w+\s*=[^=]/;
    expect(shipped.filter((file) => patches.test(readFileSync(path.join(SRC, file), "utf8")))).toEqual([]);
  });
});
