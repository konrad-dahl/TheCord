// No page address is written by hand: every link, redirect and return address inside the app comes from
// src/site/routes.ts, so each language keeps its own. The API paths (/api/...) carry no language and stay literal.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" || name === "api" ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

// A string, template or JSX attribute that starts with one of the app's page paths, or is the bare root.
const PAGE_PATH = /["'`]\/(?:en(?![\w-])|servers|settings|invite|demo|meddelanden|messages)|["'`]\/["'`]/;
// The demo cookie is scoped to the whole site, and the chat client's place before a window exists is the bare root: neither is a page address.
const ALLOWED = /path(?:name)?:\s*"\/"/;

describe("page addresses", () => {
  it("are written only in routes.ts", () => {
    const hits: string[] = [];
    for (const file of files(SRC)) {
      if (file.endsWith(join("site", "routes.ts"))) continue;
      // The e2ee client holds API paths only, relative to /api/e2ee, and no page address.
      if (file.endsWith(join("e2ee", "api.ts"))) continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (PAGE_PATH.test(line) && !ALLOWED.test(line)) hits.push(`${relative(SRC, file)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
