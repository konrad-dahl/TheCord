// @vitest-environment node
// The pieces of a rebuild that a second party relies on: the hash two manifests are compared by, how two manifests are compared,
// that the build is named after its commit, and that the rebuild script refuses to start without what makes a build repeatable.
// A whole rebuild takes a minute and the dependencies; it was run twice and the run is in docs/verify-build.md.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error a plain ES module with no types
import * as lib from "../../scripts/lib/manifest.mjs";

const root = path.resolve(__dirname, "../..");
const commit = "ff7992779a9ce90813792665817d4fd022ee2808";
const manifest = (files: Record<string, string>, extra: Record<string, unknown> = {}) => lib.canonicalManifest({ commit, sequence: 1700000000, files, ...extra });

describe("the manifest hash", () => {
  it("is the sha256 of the manifest's bytes, the same for the same files and different for any change", () => {
    const a = manifest({ "_next/static/a.js": "sha384-aaa", "chat-sw.js": "sha384-bbb" });
    const sameFilesOtherOrder = manifest({ "chat-sw.js": "sha384-bbb", "_next/static/a.js": "sha384-aaa" });
    expect(lib.manifestHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(lib.manifestHash(sameFilesOtherOrder)).toBe(lib.manifestHash(a));
    expect(lib.manifestHash(manifest({ "_next/static/a.js": "sha384-aaa", "chat-sw.js": "sha384-ccc" }))).not.toBe(lib.manifestHash(a));
    expect(lib.manifestHash(manifest({ "_next/static/a.js": "sha384-aaa", "chat-sw.js": "sha384-bbb" }, { sequence: 1700000001 }))).not.toBe(lib.manifestHash(a));
  });
});

describe("two manifests compared", () => {
  const ours = manifest({ "a.js": "sha384-1", "b.js": "sha384-2", "c.js": "sha384-3" });

  it("match when they are the same bytes", () => {
    expect(lib.compareManifests(ours, manifest({ "c.js": "sha384-3", "b.js": "sha384-2", "a.js": "sha384-1" }))).toMatchObject({ ok: true, differ: [], onlyOurs: [], onlyTheirs: [] });
  });

  it("name the files that differ and the files only one side holds", () => {
    const theirs = manifest({ "a.js": "sha384-1", "b.js": "sha384-X", "d.js": "sha384-4" });
    expect(lib.compareManifests(ours, theirs)).toEqual({ ok: false, sameCommit: true, differ: ["b.js"], onlyOurs: ["c.js"], onlyTheirs: ["d.js"] });
  });

  it("do not match when the commit or the sequence differs, even with the same files", () => {
    const files = { "a.js": "sha384-1", "b.js": "sha384-2", "c.js": "sha384-3" };
    expect(lib.compareManifests(ours, lib.canonicalManifest({ commit: "a".repeat(40), sequence: 1700000000, files }))).toMatchObject({ ok: false, sameCommit: false });
    expect(lib.compareManifests(ours, lib.canonicalManifest({ commit, sequence: 1, files }))).toMatchObject({ ok: false, sameCommit: false });
  });
});

describe("the build's name", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function loadConfig(env: Record<string, string>) {
    vi.resetModules();
    delete process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const config = (await import("../../next.config")).default;
    return { id: await config.generateBuildId?.(), key: process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY };
  }

  it("is the commit, with a key derived from it, so a rebuild of the commit is named the same", async () => {
    const first = await loadConfig({ SOURCE_COMMIT: commit });
    const second = await loadConfig({ SOURCE_COMMIT: commit });
    const other = await loadConfig({ SOURCE_COMMIT: "a".repeat(40) });
    expect(first.id).toBe(commit);
    expect(first.key).toBe(second.key);
    expect(Buffer.from(first.key ?? "", "base64")).toHaveLength(32);
    expect(other.key).not.toBe(first.key);
    delete process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
  });

  it("is left to Next, at random, when there is no commit, and a key given in the environment is kept", async () => {
    expect((await loadConfig({ SOURCE_COMMIT: "" })).id).toBeNull();
    expect((await loadConfig({ SOURCE_COMMIT: "" })).key).toBeUndefined();
    vi.stubEnv("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY", "kept");
    vi.resetModules();
    vi.stubEnv("SOURCE_COMMIT", commit);
    await import("../../next.config");
    expect(process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY).toBe("kept");
    delete process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
  });
});

describe("the rebuild script", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(root, "scripts/reproduce-build.mjs"), ...args], { encoding: "utf8" });

  it("refuses a commit that is not a full sha, and a build with no Clerk key, before it clones anything", () => {
    const noCommit = run("--clerk-key", "pk_live_abc");
    expect(noCommit.status).toBe(2);
    expect(noCommit.stderr).toContain("--commit");
    const shortCommit = run("--commit", "ff79927", "--clerk-key", "pk_live_abc");
    expect(shortCommit.status).toBe(2);
    const noKey = run("--commit", commit);
    expect(noKey.status).toBe(2);
    expect(noKey.stderr).toContain("--clerk-key");
  });
});

describe("the signing gate", () => {
  const files = { "_next/static/a.js": "sha384-aaa", "chat-sw.js": "sha384-bbb" };
  const served = manifest(files);
  const history = (time: number | null, main: boolean) => ({ commitTime: () => time, onMain: () => main });

  it("accepts a served manifest whose commit is on main and whose sequence is that commit's time", () => {
    expect(lib.checkServedManifest(served, history(1700000000, true))).toEqual({ ok: true, commit, sequence: 1700000000 });
  });

  it("refuses a commit the public repository does not have, one that is not on main, and a sequence that is not the commit's time", () => {
    expect(lib.checkServedManifest(served, history(null, true))).toMatchObject({ ok: false });
    expect(lib.checkServedManifest(served, history(1700000000, false))).toMatchObject({ ok: false });
    expect(lib.checkServedManifest(served, history(1700000001, true))).toMatchObject({ ok: false });
  });

  it("refuses text that is not a TheCord manifest naming a full sha, so nothing from it reaches a command", () => {
    const refused = (text: string) => lib.checkServedManifest(text, history(1700000000, true)).ok;
    expect(refused("<html>a preview's page</html>")).toBe(false);
    expect(refused(JSON.stringify({ app: "thecord", commit: "main", sequence: 1700000000, files }))).toBe(false);
    expect(refused(JSON.stringify({ app: "thecord", commit: `${commit.slice(0, 7)}`, sequence: 1700000000, files }))).toBe(false);
    expect(refused(JSON.stringify({ app: "thecord", commit: `${commit}; id`, sequence: 1700000000, files }))).toBe(false);
    expect(refused(JSON.stringify({ app: "other", commit, sequence: 1700000000, files }))).toBe(false);
  });

  it("signs only when the rebuilt manifest and the served one are the same bytes", () => {
    expect(lib.requireSameManifest(manifest(files), served)).toMatchObject({ ok: true, hash: lib.manifestHash(served) });
    const altered = manifest({ ...files, "chat-sw.js": "sha384-evil" });
    expect(lib.requireSameManifest(altered, served)).toMatchObject({ ok: false, rebuilt: lib.manifestHash(altered), served: lib.manifestHash(served) });
    expect(lib.requireSameManifest(manifest({ ...files, "extra.js": "sha384-x" }), served).ok).toBe(false);
  });
});

describe("the signing gate's script", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(root, "scripts/check-served-build.mjs"), ...args], { encoding: "utf8" });
  const write = (name: string, text: string) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "gate-")), name);
    writeFileSync(file, text);
    return file;
  };

  it("exits 0 for the same manifest and 1 for a different one, naming both hashes", () => {
    const a = write("a.json", manifest({ "a.js": "sha384-1" }));
    const same = write("b.json", manifest({ "a.js": "sha384-1" }));
    const other = write("c.json", manifest({ "a.js": "sha384-2" }));
    expect(run("same", "--rebuilt", a, "--served", same).status).toBe(0);
    const refused = run("same", "--rebuilt", a, "--served", other);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("REFUSED");
  });

  it("refuses a served manifest that is not a manifest, before any git command", () => {
    expect(run("commit", "--manifest", write("p.json", "<html>preview</html>")).status).toBe(1);
  });

  it("refuses a manifest whose commit this clone does not have", () => {
    expect(run("commit", "--manifest", write("m.json", manifest({ "a.js": "sha384-1" })), "--branch", "HEAD").status).toBe(1);
  });
});
