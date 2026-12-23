// @vitest-environment node
// Recording a signed build in Sigstore's public Rekor log and checking that it is there (scripts/sign-manifest.mjs,
// scripts/log-manifest.mjs, scripts/verify-manifest.mjs and scripts/lib/rekor.mjs). Rekor itself is a log in memory behind a
// local address, with a key of its own: nothing here writes to the public log.
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain ES module with no types
import * as manifestLib from "../../scripts/lib/manifest.mjs";
// @ts-expect-error a plain ES module with no types
import * as rekor from "../../scripts/lib/rekor.mjs";
// @ts-expect-error a plain ES module with no types
import { TestRekorLog } from "../../scripts/lib/rekor-test-log.mjs";

const root = path.resolve(__dirname, "../..");
// the script tries a dropped connection again after a pause; the tests need no pause
process.env.REKOR_RETRY_PAUSE_MS = "1";

const run = (script: string, ...args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [path.join(root, "scripts", script), ...args], { encoding: "utf8" }, (error, stdout, stderr) => {
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });

/** Rekor's `/api/v1/log/entries` as far as the scripts use it: 201 with the entry, 409 with its address when it is there already. */
function fakeRekor(log: InstanceType<typeof TestRekorLog>) {
  const held = new Map<string, unknown>();
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url?.startsWith("/api/v1/log/entries/")) {
        const entry = held.get(req.url.split("/").pop()!);
        res.statusCode = entry ? 200 : 404;
        return res.end(JSON.stringify(entry ? { [(entry as { uuid: string }).uuid]: entry } : {}));
      }
      const proposed = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      const content = proposed?.spec?.proposedContent;
      if (req.method !== "POST" || proposed.kind !== "dsse" || !content) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ code: 400, message: `entry kind '${proposed.kind}' is not enabled for submission on this server` }));
      }
      const pem = Buffer.from(content.verifiers[0], "base64").toString();
      const body = TestRekorLog.dsseBody({ envelope: content.envelope, publicKeyBase64: pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "") });
      const id = body.spec.envelopeHash.value;
      const existing = [...held.values()].find((entry) => (entry as { id: string }).id === id) as { uuid: string } | undefined;
      if (existing) {
        res.statusCode = 409;
        res.setHeader("Location", `/api/v1/log/entries/${existing.uuid}`);
        return res.end(JSON.stringify({ code: 409, message: "an equivalent entry already exists" }));
      }
      const entry = { ...log.record(body), id };
      held.set(entry.uuid, entry);
      res.statusCode = 201;
      const { uuid, ...rest } = entry;
      res.end(JSON.stringify({ [uuid]: rest }));
    });
  });
  return {
    requests,
    start: () => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))),
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

let tmp: string;
let out: string;
let keys: { privateKeyPem: string; publicKeyBase64: string };
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "build-log-"));
  out = path.join(tmp, "build-manifest");
  mkdirSync(out);
  keys = manifestLib.generateKeyPair();
  writeFileSync(path.join(tmp, "owner.pem"), keys.privateKeyPem, { mode: 0o600 });
  writeFileSync(path.join(out, "build-manifest.json"), manifestLib.canonicalManifest({ commit: "a".repeat(40), sequence: 1700000000, files: { "chat-sw.js": "sha384-x" } }));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const manifestFile = () => path.join(out, "build-manifest.json");
const sign = () => run("sign-manifest.mjs", "--manifest", manifestFile(), "--key", path.join(tmp, "owner.pem"));

describe("signing", () => {
  it("also writes the manifest as an envelope the owner's key signed, which carries exactly the manifest's bytes", async () => {
    expect((await sign()).code).toBe(0);
    const envelope = JSON.parse(readFileSync(path.join(out, "build-manifest.dsse.json"), "utf8"));
    expect(Buffer.from(envelope.payload, "base64").toString()).toBe(readFileSync(manifestFile(), "utf8"));
    expect(envelope.payloadType).toBe(rekor.DSSE_PAYLOAD_TYPE);
    expect(envelope.signatures).toHaveLength(1);
    // and nothing of the private key is in what was written
    for (const name of ["build-manifest.dsse.json", "build-manifest.sig", "build-key"]) expect(readFileSync(path.join(out, name), "utf8")).not.toContain("PRIVATE");
  });
});

describe("recording in the log", () => {
  it("puts the signed envelope in the log, checks the inclusion proof that comes back and writes it beside the manifest", async () => {
    await sign();
    const log = new TestRekorLog();
    const fake = fakeRekor(log);
    const url = await fake.start();
    try {
      const result = await run("log-manifest.mjs", "--manifest", manifestFile(), "--rekor", url, "--rekor-key", log.publicKeyBase64);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("the inclusion proof verifies");
      const text = readFileSync(path.join(out, "build-log.json"), "utf8");
      const manifest = readFileSync(manifestFile(), "utf8");
      const key = readFileSync(path.join(out, "build-key"), "utf8").trim();
      expect(await rekor.verifyBuildLog(text, { manifest, key }, log.publicKeyBase64)).toBe("valid");
      // it is not valid for another manifest, another key, or against Sigstore's own key
      expect(await rekor.verifyBuildLog(text, { manifest: manifest + " ", key }, log.publicKeyBase64)).toBe("invalid");
      expect(await rekor.verifyBuildLog(text, { manifest, key: manifestLib.generateKeyPair().publicKeyBase64 }, log.publicKeyBase64)).toBe("invalid");
      expect(await rekor.verifyBuildLog(text, { manifest, key })).toBe("invalid");
      // the same build again is found in the log, not put in twice
      const again = await run("log-manifest.mjs", "--manifest", manifestFile(), "--rekor", url, "--rekor-key", log.publicKeyBase64);
      expect(again.stdout).toContain("the inclusion proof verifies");
      expect(fake.requests.filter((request) => request.startsWith("POST"))).toHaveLength(2);
      expect(fake.requests.filter((request) => request.startsWith("GET"))).toHaveLength(1);
      expect(log.leaves.length).toBe(5 + 1);
    } finally {
      await fake.stop();
    }
  });

  it("writes nothing and fails when the log refuses the entry, when its proof does not check, or when the envelope is for another manifest", async () => {
    await sign();
    const log = new TestRekorLog();
    const fake = fakeRekor(log);
    const url = await fake.start();
    try {
      // Rekor's key is Sigstore's: the proof of a log with another key does not verify
      const other = await run("log-manifest.mjs", "--manifest", manifestFile(), "--rekor", url);
      expect(other.code).not.toBe(0);
      expect(other.stderr).toContain("does not verify");
      // a server that is not a Rekor
      const refused = await run("log-manifest.mjs", "--manifest", manifestFile(), "--rekor", "http://127.0.0.1:1");
      expect(refused.code).not.toBe(0);
      // an envelope signed for a manifest that has since changed
      writeFileSync(manifestFile(), readFileSync(manifestFile(), "utf8").replace("1700000000", "1700000001"));
      const changed = await run("log-manifest.mjs", "--manifest", manifestFile(), "--rekor", url, "--rekor-key", log.publicKeyBase64);
      expect(changed.stderr).toContain("not for this manifest");
      expect(() => readFileSync(path.join(out, "build-log.json"))).toThrow();
    } finally {
      await fake.stop();
    }
  });

  it("tries again after a server error and a dropped connection, and gives up after three tries", async () => {
    const answers = [new Error("socket hang up"), new Response("busy", { status: 503 }), new Response(JSON.stringify({ abc: { logIndex: 1 } }), { status: 201 })];
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(String(url));
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next as Response;
    }) as unknown as typeof fetch;
    const text = await rekor.recordInRekor({ envelope: "{}", publicKeyBase64: keys.publicKeyBase64 }, { rekorUrl: "http://rekor.test", fetchImpl, pauseMs: 1 });
    expect(JSON.parse(text)).toMatchObject({ uuid: "abc", logIndex: 1 });
    expect(calls).toHaveLength(3);
    const dead = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    await expect(rekor.recordInRekor({ envelope: "{}", publicKeyBase64: keys.publicKeyBase64 }, { rekorUrl: "http://rekor.test", fetchImpl: dead, pauseMs: 1 })).rejects.toThrow(/refused .*503/);
  });

  it("answers what Rekor says when it refuses", async () => {
    const server = createServer((_, res) => {
      res.statusCode = 400;
      res.end('{"code":400,"message":"entry kind is not enabled"}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await expect(rekor.recordInRekor({ envelope: "{}", publicKeyBase64: keys.publicKeyBase64 }, { rekorUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })).rejects.toThrow(/refused the entry: status 400/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("checking a signed build", () => {
  async function published() {
    await sign();
    const log = new TestRekorLog();
    const fake = fakeRekor(log);
    const url = await fake.start();
    await run("log-manifest.mjs", "--manifest", manifestFile(), "--rekor", url, "--rekor-key", log.publicKeyBase64);
    await fake.stop();
    return { log };
  }
  const check = (log: { publicKeyBase64: string }, ...extra: string[]) =>
    run("verify-manifest.mjs", "--manifest", manifestFile(), "--sig", path.join(out, "build-manifest.sig"), "--key", keys.publicKeyBase64, "--rekor-key", log.publicKeyBase64, ...extra);

  it("passes a build that is in the log, and names the entry", async () => {
    const { log } = await published();
    const result = await check(log, "--log", path.join(out, "build-log.json"));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("signature verifies");
    expect(result.stdout).toContain("in Rekor's public log");
  });

  it("fails a signed build that has no log entry, or whose entry is for another build, unless it is told to leave the log out", async () => {
    const { log } = await published();
    const none = await check(log);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("NOT IN THE PUBLIC LOG");
    expect(none.stderr).toContain("there is no log entry");
    // an entry of another build in the log
    const stranger = log.recordManifest("another manifest\n", keys.privateKeyPem, keys.publicKeyBase64);
    writeFileSync(path.join(tmp, "other-log.json"), JSON.stringify(stranger));
    const wrong = await check(log, "--log", path.join(tmp, "other-log.json"));
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain("does not hold this manifest");
    expect((await check(log, "--skip-log")).code).toBe(0);
  });

  it("fetches the entry from the origin it checks, and fails an origin that serves a signature and no entry", async () => {
    const { log } = await published();
    const files: Record<string, string> = {
      "build-manifest.json": readFileSync(manifestFile(), "utf8"),
      "build-manifest.sig": readFileSync(path.join(out, "build-manifest.sig"), "utf8"),
      "build-key": keys.publicKeyBase64 + "\n",
      "build-log.json": readFileSync(path.join(out, "build-log.json"), "utf8"),
    };
    const server = createServer((req, res) => {
      const body = files[(req.url ?? "").replace("/.well-known/thecord/", "")];
      res.statusCode = body === undefined ? 404 : 200;
      res.end(body ?? "");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const args = ["--origin", origin, "--key", keys.publicKeyBase64, "--rekor-key", log.publicKeyBase64];
      expect((await run("verify-manifest.mjs", ...args)).stdout).toContain("in Rekor's public log");
      delete files["build-log.json"];
      const refused = await run("verify-manifest.mjs", ...args);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("NOT IN THE PUBLIC LOG");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("the preview", () => {
  it("shows the worker refusing a signed build that is not in the log, and taking one that is", async () => {
    const result = await run("preview-build-log.mjs");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("signed, and not in the log         -> the worker: refused");
    expect(result.stdout).toContain("signed, and in the public log      -> the worker: pinned");
    expect(result.stdout).not.toContain("FAIL");
  });
});
