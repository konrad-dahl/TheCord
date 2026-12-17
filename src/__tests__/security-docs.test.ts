// @vitest-environment node
// The pages under docs/security name files, tables, routes and constants. A page that points at something that is not there
// says something untrue, so each reference is looked up, and the README has to link every page.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const DIR = path.join(ROOT, "docs/security");
const pages = readdirSync(DIR).filter((name) => name.endsWith(".md"));
const read = (name: string) => readFileSync(path.join(DIR, name), "utf8");
const schema = readFileSync(path.join(ROOT, "prisma/schema.prisma"), "utf8");

describe("docs/security", () => {
  it("holds the pages the card names", () => {
    for (const name of ["README.md", "design.md", "threat-model.md", "server-visible-data.md", "web-client-limit.md", "lost-keys.md", "verify-build.md"]) {
      expect(pages).toContain(name);
    }
  });

  it("is linked, page by page, from the project README", () => {
    const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
    for (const name of pages) {
      expect(readme, name).toContain(name === "README.md" ? "docs/security/README.md" : `docs/security/${name}`);
    }
  });

  it("links only to files that exist", () => {
    for (const name of pages) {
      for (const match of read(name).matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
        const target = match[1];
        if (/^[a-z]+:/.test(target)) continue;
        expect(existsSync(path.resolve(DIR, target)), `${name} -> ${target}`).toBe(true);
      }
    }
  });

  it("names only source paths that exist", () => {
    for (const name of pages) {
      for (const match of read(name).matchAll(/`((?:src|scripts|public|prisma|docs)\/[^`\s]+?)`/g)) {
        const reference = match[1].replace(/\/$/, "");
        if (reference.includes("[") || reference.includes("<") || reference.includes("*")) continue;
        expect(existsSync(path.join(ROOT, reference)), `${name}: ${reference}`).toBe(true);
      }
    }
  });

  it("names only database tables that exist", () => {
    for (const name of pages) {
      for (const match of read(name).matchAll(/`(E2ee[A-Za-z]+|ChannelRead|ConversationRead|ChannelMember|Member|Conversation|Report)`/g)) {
        expect(schema, `${name}: ${match[1]}`).toMatch(new RegExp(`^model ${match[1]} \\{`, "m"));
      }
    }
  });

  it("states the numbers the code holds", () => {
    const wasm = readFileSync(path.join(ROOT, "src/lib/e2ee/wasm/src/lib.rs"), "utf8");
    const limits = readFileSync(path.join(ROOT, "src/lib/e2ee-server/limits.ts"), "utf8");
    expect(wasm).toContain("padding_size(64)");
    expect(wasm).toContain("MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519");
    expect(wasm).toMatch(/MAX_PAST_EPOCHS: usize = 8;/);
    expect(limits).toContain("MAX_LIVE_DEVICES = 10");
    expect(limits).toContain("BLOB_MAX_BYTES = 960 * 1024");
    expect(limits).toContain("BLOB_QUOTA_BYTES = 256 * 1024 * 1024");
    expect(limits).toContain("BLOB_QUOTA_COUNT = 1000");
  });

  it("quotes the web client's sentence as the app shows it", () => {
    const dictionary = readFileSync(path.join(ROOT, "src/i18n/dictionary.ts"), "utf8");
    const sentence =
      "The web version of TheCord protects your messages from our database, backups, logs and media server. A person who controls our web server can ship altered code to the web client. TheCord has no desktop or mobile app today, so this limit applies to everyone who uses it.";
    expect(dictionary).toContain(sentence);
    expect(read("web-client-limit.md")).toContain(sentence);
  });
});
