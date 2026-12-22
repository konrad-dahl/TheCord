// @vitest-environment node
// The build manifest and its signature (scripts/lib/manifest.mjs and the scripts around it): what is listed, that the signed
// bytes are canonical, that a signature verifies only for its own manifest and key, and that a changed file is found.
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain ES module with no types
import * as lib from "../../scripts/lib/manifest.mjs";

const root = path.resolve(__dirname, "../..");
const script = (name: string, ...args: string[]) => execFileSync(process.execPath, [path.join(root, "scripts", name), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "manifest-"));
  mkdirSync(path.join(tmp, "dist/static/chunks"), { recursive: true });
  mkdirSync(path.join(tmp, "dist/server"), { recursive: true });
  mkdirSync(path.join(tmp, "public"), { recursive: true });
  writeFileSync(path.join(tmp, "dist/static/chunks/app.js"), "console.log(1)");
  writeFileSync(path.join(tmp, "dist/static/chunks/app.css"), "a{}");
  writeFileSync(path.join(tmp, "public/chat-sw.js"), "worker");
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function build(extra: string[] = []) {
  return script("build-manifest.mjs", "--dist", path.join(tmp, "dist"), "--public", path.join(tmp, "public"), "--out", path.join(tmp, "out"), "--commit", "abcdef1234567", "--sequence", "1700000000", ...extra);
}
const manifestPath = () => path.join(tmp, "out/build-manifest.json");

describe("the manifest", () => {
  it("lists every file the browser can be sent, as the URL it is asked for at, with its sha384", () => {
    build();
    const manifest = JSON.parse(readFileSync(manifestPath(), "utf8"));
    expect(Object.keys(manifest.files)).toEqual(["_next/static/chunks/app.css", "_next/static/chunks/app.js", "chat-sw.js"]);
    expect(manifest.files["chat-sw.js"]).toBe(lib.integrityOf(Buffer.from("worker")));
    expect(manifest).toMatchObject({ app: "thecord", algorithm: "sha384", commit: "abcdef1234567", sequence: 1700000000, version: 1 });
  });

  it("is written the same way every time, so a signature over it can be reproduced by a second build", () => {
    build();
    const first = readFileSync(manifestPath(), "utf8");
    build();
    expect(readFileSync(manifestPath(), "utf8")).toBe(first);
    expect(first.endsWith("\n")).toBe(true);
    expect(lib.canonicalManifest({ commit: "abcdef1234567", sequence: 1700000000, files: { b: "2", a: "1" } })).toContain('"a": "1",\n    "b": "2"');
  });

  it("gives Next the hashes of its scripts and styles, where Next looks for them, and leaves the other files out", () => {
    build();
    const sri = JSON.parse(readFileSync(path.join(tmp, "dist/server/subresource-integrity-manifest.json"), "utf8"));
    expect(sri).toEqual({
      "static/chunks/app.css": lib.integrityOf(Buffer.from("a{}")),
      "static/chunks/app.js": lib.integrityOf(Buffer.from("console.log(1)")),
    });
  });

  it("is refused without a commit or a sequence, which a worker needs to tell a newer build from an old one", () => {
    expect(() => script("build-manifest.mjs", "--dist", path.join(tmp, "dist"), "--out", path.join(tmp, "out"), "--commit", "nothex!", "--sequence", "5")).toThrow(/No commit/);
    expect(() => script("build-manifest.mjs", "--dist", path.join(tmp, "dist"), "--out", path.join(tmp, "out"), "--commit", "abcdef1", "--sequence", "0")).toThrow(/No sequence/);
  });
});

describe("the signature", () => {
  it("verifies for the manifest and the key it was made with, and for nothing else", () => {
    const owner = lib.generateKeyPair();
    const other = lib.generateKeyPair();
    build();
    const text = readFileSync(manifestPath(), "utf8");
    const signature = lib.signManifest(text, owner.privateKeyPem);
    expect(lib.verifyManifest(text, signature, owner.publicKeyBase64)).toBe(true);
    expect(lib.verifyManifest(text + " ", signature, owner.publicKeyBase64)).toBe(false);
    expect(lib.verifyManifest(text.replace("1700000000", "1700000001"), signature, owner.publicKeyBase64)).toBe(false);
    expect(lib.verifyManifest(text, signature, other.publicKeyBase64)).toBe(false);
    expect(lib.verifyManifest(text, "not base64 at all!", owner.publicKeyBase64)).toBe(false);
    expect(lib.verifyManifest(text, signature, "")).toBe(false);
  });

  it("is made by the signing script with a key file, written beside the manifest with the public key, and checked by the verifying script", () => {
    const keyFile = path.join(tmp, "owner.pem");
    const out = script("manifest-keygen.mjs", keyFile);
    const publicKey = /public key: (\S+)/.exec(out)![1];
    expect(out).not.toContain("PRIVATE");
    build();
    script("sign-manifest.mjs", "--manifest", manifestPath(), "--key", keyFile);
    expect(readFileSync(path.join(tmp, "out/build-key"), "utf8").trim()).toBe(publicKey);
    const verified = script("verify-manifest.mjs", "--manifest", manifestPath(), "--sig", path.join(tmp, "out/build-manifest.sig"), "--key", publicKey, "--dist", path.join(tmp, "dist"), "--public", path.join(tmp, "public"), "--skip-log");
    expect(verified).toContain("signature verifies");
    expect(verified).toContain("the build folder matches");
  });

  it("is not made by the key generator inside this repository, and not over a key that exists", () => {
    expect(() => script("manifest-keygen.mjs", path.join(root, "owner.pem"))).toThrow(/inside the repository/);
    const keyFile = path.join(tmp, "owner.pem");
    script("manifest-keygen.mjs", keyFile);
    expect(() => script("manifest-keygen.mjs", keyFile)).toThrow(/exists/);
  });

  it("is checked against the key you pass, never the one a server publishes", () => {
    const owner = lib.generateKeyPair();
    const impostor = lib.generateKeyPair();
    build();
    const text = readFileSync(manifestPath(), "utf8");
    writeFileSync(path.join(tmp, "m.sig"), lib.signManifest(text, impostor.privateKeyPem));
    expect(() => script("verify-manifest.mjs", "--manifest", manifestPath(), "--sig", path.join(tmp, "m.sig"), "--key", owner.publicKeyBase64, "--skip-log")).toThrow(/DOES NOT VERIFY/);
  });
});

describe("the verifying script against an origin", () => {
  // The script runs as a child process while this process serves the origin, so it is run asynchronously.
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; stderr: string; stdout: string }>((resolve) => {
      execFile(process.execPath, [path.join(root, "scripts", "verify-manifest.mjs"), ...args], { encoding: "utf8" }, (error, stdout, stderr) => {
        resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, stderr, stdout });
      });
    });

  async function withOrigin(files: Record<string, string>, check: (origin: string, requests: string[]) => Promise<void>) {
    const requests: string[] = [];
    const server = createServer((req, res) => {
      requests.push(req.url ?? "");
      const body = files[(req.url ?? "").replace("/.well-known/thecord/", "")];
      res.statusCode = body === undefined ? 404 : 200;
      res.end(body ?? "");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await check(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  function publish(keys: { privateKeyPem: string; publicKeyBase64: string }) {
    build();
    const text = readFileSync(manifestPath(), "utf8");
    return { [lib.MANIFEST_FILE]: text, [lib.SIGNATURE_FILE]: lib.signManifest(text, keys.privateKeyPem), [lib.KEY_FILE]: keys.publicKeyBase64 };
  }

  it("is refused without a key, or with an empty one, before anything is fetched", async () => {
    const files = publish(lib.generateKeyPair());
    await withOrigin(files, async (origin, requests) => {
      for (const args of [["--origin", origin], ["--origin", origin, "--key", ""], ["--origin", origin, "--key", "  "], ["--origin", origin, "--key", "--dist"]]) {
        const result = await run(...args);
        expect(result.code).not.toBe(0);
        expect(result.stderr).toContain("Pass --key");
        expect(result.stdout).not.toContain("signature verifies");
      }
      expect(requests).toEqual([]);
    });
  });

  it("throws when the key the origin publishes is not the key you pass, and never takes the origin's key instead", async () => {
    const files = publish(lib.generateKeyPair());
    await withOrigin(files, async (origin) => {
      const result = await run("--origin", origin, "--key", lib.generateKeyPair().publicKeyBase64);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("is not the key you pass");
      expect(result.stdout).not.toContain("signature verifies");
    });
  });
});

describe("a build checked against its manifest", () => {
  it("is found changed, missing or extended", () => {
    build();
    const text = readFileSync(manifestPath(), "utf8");
    const paths = { distDir: path.join(tmp, "dist"), publicDir: path.join(tmp, "public") };
    expect(lib.compareWithDisk(text, paths).ok).toBe(true);
    writeFileSync(path.join(tmp, "dist/static/chunks/app.js"), "steal()");
    writeFileSync(path.join(tmp, "dist/static/chunks/new.js"), "new");
    rmSync(path.join(tmp, "dist/static/chunks/app.css"));
    expect(lib.compareWithDisk(text, paths)).toMatchObject({ differ: ["_next/static/chunks/app.js"], missing: ["_next/static/chunks/app.css"], extra: ["_next/static/chunks/new.js"], ok: false });
  });

  it("is found changed on a live origin, file by file", async () => {
    build();
    const text = readFileSync(manifestPath(), "utf8");
    const served: Record<string, string> = { "_next/static/chunks/app.js": "console.log(1)", "_next/static/chunks/app.css": "a{}", "chat-sw.js": "worker" };
    const fetchImpl = async (url: string) => {
      const body = served[url.replace("https://chat.example/", "")];
      return body === undefined ? new Response("", { status: 404 }) : new Response(body);
    };
    expect((await lib.compareWithOrigin(text, "https://chat.example", fetchImpl)).ok).toBe(true);
    served["_next/static/chunks/app.js"] = "steal()";
    delete served["chat-sw.js"];
    const result = await lib.compareWithOrigin(text, "https://chat.example", fetchImpl);
    expect(result.bad.map((b: { name: string }) => b.name).sort()).toEqual(["_next/static/chunks/app.js", "chat-sw.js"]);
  });
});
