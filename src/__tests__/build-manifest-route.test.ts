// @vitest-environment node
// What the server publishes of the build: the manifest, its signature, the public key and its entry in the public log, from the folder the deploy puts
// them in, and only while the switch is on. The server relays four files; it cannot make a signature or a log entry.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishedFile } from "@/lib/build-manifest";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "published-"));
  writeFileSync(path.join(dir, "build-manifest.json"), '{"version":1}\n');
  writeFileSync(path.join(dir, "build-manifest.sig"), "c2ln\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const on = (extra: Record<string, string> = {}) => ({ E2EE_ENABLED: "true", BUILD_MANIFEST_DIR: dir, ...extra });

describe("the published build", () => {
  it("answers the manifest and the signature as they are, never cached, never run", async () => {
    const manifest = await publishedFile("build-manifest.json", on());
    expect(manifest.status).toBe(200);
    expect(await manifest.text()).toBe('{"version":1}\n');
    expect(manifest.headers.get("cache-control")).toBe("no-store");
    expect(manifest.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await (await publishedFile("build-manifest.sig", on())).text()).toBe("c2ln\n");
  });

  it("answers the build's log entry as it is, as JSON, and 404 for a build that was not put in the log", async () => {
    expect((await publishedFile("build-log.json", on())).status).toBe(404);
    writeFileSync(path.join(dir, "build-log.json"), '{"logIndex":1}\n');
    const entry = await publishedFile("build-log.json", on());
    expect(entry.status).toBe(200);
    expect(entry.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(entry.headers.get("cache-control")).toBe("no-store");
    expect(await entry.text()).toBe('{"logIndex":1}\n');
  });

  it("answers 404 for a file that is not there, such as the signature of a build nobody has signed yet, and with the switch off", async () => {
    expect((await publishedFile("build-key", on())).status).toBe(404);
    expect((await publishedFile("build-manifest.json", { BUILD_MANIFEST_DIR: dir })).status).toBe(404);
    expect((await publishedFile("build-manifest.json", { E2EE_ENABLED: "true", BUILD_MANIFEST_DIR: path.join(dir, "none") })).status).toBe(404);
  });

  it("takes the public key from the environment when a deploy sets it, and from the folder otherwise", async () => {
    expect(await (await publishedFile("build-key", on({ BUILD_MANIFEST_PUBLIC_KEY: " KEY \n" }))).text()).toBe("KEY\n");
    writeFileSync(path.join(dir, "build-key"), "FROMFILE\n");
    expect(await (await publishedFile("build-key", on())).text()).toBe("FROMFILE\n");
  });
});
