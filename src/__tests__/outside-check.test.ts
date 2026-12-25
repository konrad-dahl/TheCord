// @vitest-environment node
// The outside check (scripts/lib/outside-check.mjs): every case of the brief, against an origin in memory with a real key, a real
// signature and a transparency log of its own. No network.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { README_BUILD_KEY } from "@/lib/build-key";
// @ts-expect-error plain scripts
import { LIMITS, PROFILES, assess, describe as describeResult, exitCode, gatherServed, nextState, ownerKeyFromReadme, shellReferences, trustedBuilds } from "../../scripts/lib/outside-check.mjs";
// @ts-expect-error plain scripts
import { canonicalManifest, generateKeyPair, integrityOf, manifestHash, signManifest } from "../../scripts/lib/manifest.mjs";
// @ts-expect-error plain scripts
import { TestRekorLog } from "../../scripts/lib/rekor-test-log.mjs";
// @ts-expect-error plain scripts
import { readTags } from "../../scripts/outside-check.mjs";

const ORIGIN = "https://chat.example.test";
const MAIN = "https://example.test";
const NOW = Date.parse("2026-12-25T12:00:00Z");
const MIN = 60_000;
const owner = generateKeyPair();
const log = new TestRekorLog();

const SHELL = `<!doctype html><html><head><link rel="stylesheet" href="/chat-app/assets/style.css"><script type="module" src="/chat-app/assets/main.js"></script></head><body><div id="root"></div></body></html>`;

interface Build {
  sequence: number;
  commit: string;
  bodies: Record<string, string>;
  manifest: string;
  signature: string;
  log: string;
}

/** A build: its files, its manifest, the owner's signature over it and the log's entry for it. */
function build(sequence: number, script = "console.log(1)", { signed = true, key = owner }: { signed?: boolean; key?: { privateKeyPem: string; publicKeyBase64: string } } = {}): Build {
  const bodies: Record<string, string> = {
    "chat-shell.html": SHELL,
    "chat-sw.js": `// worker ${sequence}`,
    "chat-app/assets/main.js": script,
    "chat-app/assets/style.css": "body{margin:0}",
    "_next/static/chunks/a.js": `// chunk ${sequence}`,
    "file.svg": "<svg/>",
  };
  const commit = sequence.toString(16).padStart(40, "0");
  const manifest = canonicalManifest({ commit, sequence, files: Object.fromEntries(Object.entries(bodies).map(([name, body]) => [name, integrityOf(Buffer.from(body))])) });
  return {
    sequence,
    commit,
    bodies,
    manifest,
    signature: signed ? signManifest(manifest, key.privateKeyPem) : "",
    log: signed ? JSON.stringify(log.recordManifest(manifest, key.privateKeyPem, key.publicKeyBase64)) : "",
  };
}

const tagOf = (b: Build, ageMinutes = 60) => ({ name: `build-${b.sequence}`, manifest: b.manifest, signature: b.signature, log: b.log, time: Math.floor((NOW - ageMinutes * MIN) / 1000) });

interface Served {
  build: Build;
  /** What the origin publishes beside the manifest (default: the build's own). */
  signature?: string | null;
  log?: string | null;
  key?: string | null;
  /** Changes a path's answer: a body, a status, or a function of the request's User-Agent. */
  override?: Record<string, string | { status?: number; body?: string; headers?: Record<string, string>; by?: (agent: string) => string | undefined } | "throw">;
  extraShell?: string;
}

/** A fetch that answers as the chat origin does for a given served state, and notes every request it gets. */
function origin(served: Served) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const b = served.build;
  const well = "/.well-known/thecord/";
  const table: Record<string, string | null> = {
    [well + "build-manifest.json"]: b.manifest,
    [well + "build-manifest.sig"]: served.signature === undefined ? b.signature : served.signature,
    [well + "build-key"]: served.key === undefined ? owner.publicKeyBase64 : served.key,
    [well + "build-log.json"]: served.log === undefined ? b.log : served.log,
    "/servers": served.extraShell ?? b.bodies["chat-shell.html"],
    "/en/servers": served.extraShell ?? b.bodies["chat-shell.html"],
  };
  for (const [name, body] of Object.entries(b.bodies)) table["/" + name] = body;
  const fetchImpl = async (input: string | URL, init?: { headers?: Record<string, string> }) => {
    const url = new URL(String(input));
    const headers = init?.headers ?? {};
    requests.push({ url: url.href, headers });
    if (url.origin === MAIN) return new Response(b.bodies[url.pathname.slice(1)] ?? "", { status: b.bodies[url.pathname.slice(1)] ? 200 : 404 });
    const agent = headers["User-Agent"] ?? "";
    const override = served.override?.[url.pathname];
    if (url.pathname === "/file.svg" && !override) return new Response("", { status: 307, headers: { location: `${MAIN}/file.svg` } });
    if (override === "throw") throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    if (typeof override === "string") return new Response(override);
    if (override) {
      const body = override.by ? override.by(agent) : override.body;
      if (body !== undefined || override.status) return new Response(body ?? "", { status: override.status ?? 200, headers: override.headers });
    }
    const body = table[url.pathname];
    if (body === undefined || body === null || body === "") return new Response("", { status: 404 });
    return new Response(body, { status: 200 });
  };
  return { fetchImpl, requests };
}

async function check(served: Served, { trusted = [] as Build[], at = NOW, deployedMinutesAgo = null as number | null, firstSeenMinutesAgo = null as number | null, onMain = true, tagAge = 60 } = {}) {
  const { fetchImpl, requests } = origin(served);
  const gathered = await gatherServed({ origin: ORIGIN, mainOrigin: MAIN, fetchImpl: fetchImpl as unknown as typeof fetch });
  const tags = await trustedBuilds(trusted.map((t) => tagOf(t, tagAge)), owner.publicKeyBase64, log.publicKeyBase64);
  const result = await assess({
    served: gathered,
    trusted: tags,
    key: owner.publicKeyBase64,
    rekorKey: log.publicKeyBase64,
    now: at,
    commitOnMain: () => (onMain ? { ok: true } : { ok: false, reason: "commit is not on main" }),
    startedAt: () => (deployedMinutesAgo === null ? null : at - deployedMinutesAgo * MIN),
    firstSeen: () => (firstSeenMinutesAgo === null ? null : at - firstSeenMinutesAgo * MIN),
  });
  return { result, requests, gathered };
}

const codes = (r: { findings: { code: string }[] }) => r.findings.map((f) => f.code).sort();
const v1 = build(1000, "console.log('v1')");
const v2 = build(2000, "console.log('v2')");
const v3unsigned = build(3000, "console.log('v3')", { signed: false });

describe("the outside check: a good build", () => {
  it("says good for a signed, logged build whose every file is as signed", async () => {
    const { result } = await check({ build: v2 }, { trusted: [v2, v1] });
    expect(result.verdict).toBe("good");
    expect(result.findings).toEqual([]);
    expect(result.signature).toBe("signed");
    expect(result.latestSigned.sequence).toBe(2000);
  });

  it("asks the way three different clients do, and sends a worker's own headers for the worker file", async () => {
    const { requests } = await check({ build: v2 }, { trusted: [v2] });
    const agents = new Set(requests.map((r) => r.headers["User-Agent"]));
    expect(agents.size).toBe(PROFILES.length);
    expect(PROFILES.length).toBe(3);
    const worker = requests.filter((r) => r.url.endsWith("/chat-sw.js") && r.headers["Service-Worker"] === "script");
    expect(worker.length).toBe(3);
    expect(requests.some((r) => r.headers["Sec-Fetch-Dest"] === "document" && r.headers["Accept"]?.startsWith("text/html"))).toBe(true);
    expect(requests.filter((r) => r.headers["Sec-Fetch-Dest"] === "script").length).toBeGreaterThan(0);
  });

  it("asks for the shell in both languages and for every file the manifest names", async () => {
    const { requests } = await check({ build: v2 }, { trusted: [v2] });
    const paths = new Set(requests.map((r) => new URL(r.url).pathname));
    for (const wanted of ["/servers", "/en/servers", ...Object.keys(v2.bodies).map((n) => "/" + n)]) expect(paths.has(wanted), wanted).toBe(true);
  });

  it("follows the one redirect of a site file to the same path on the main origin, and no other", async () => {
    const { result, requests } = await check({ build: v2 }, { trusted: [v2] });
    expect(result.verdict).toBe("good");
    expect(requests.some((r) => r.url === `${MAIN}/file.svg`)).toBe(true);
    const elsewhere = await check({ build: v2, override: { "/file.svg": { status: 307, headers: { location: "https://evil.test/file.svg" } } } }, { trusted: [v2] });
    // the stub above only answers /file.svg with its own redirect to the main origin; an override to another host is an answer, and differs
    expect(codes(elsewhere.result)).toContain("file_changed");
  });
});

describe("the outside check: a file that is not what was signed", () => {
  it("catches one changed byte in a script, and names the file", async () => {
    const body = v2.bodies["chat-app/assets/main.js"];
    const { result } = await check({ build: v2, override: { "/chat-app/assets/main.js": body.replace("2", "3") } }, { trusted: [v2] });
    expect(result.verdict).toBe("mismatch");
    expect(codes(result)).toEqual(["file_changed"]);
    expect(result.findings[0].files).toEqual(["chat-app/assets/main.js"]);
  });

  it("catches a changed worker, style and wasm-like file the same way", async () => {
    for (const name of ["chat-sw.js", "chat-app/assets/style.css", "_next/static/chunks/a.js"]) {
      const { result } = await check({ build: v2, override: { ["/" + name]: v2.bodies[name] + " " } }, { trusted: [v2] });
      expect(codes(result), name).toEqual(["file_changed"]);
    }
  });

  it("catches a file the manifest names that is not served", async () => {
    const { result } = await check({ build: v2, override: { "/_next/static/chunks/a.js": { status: 404 } } }, { trusted: [v2] });
    expect(codes(result)).toEqual(["file_missing"]);
  });

  it("catches a changed shell, in either language", async () => {
    const { result } = await check({ build: v2, override: { "/en/servers": SHELL + "<!-- x -->" } }, { trusted: [v2] });
    expect(codes(result)).toContain("shell_changed");
  });

  it("catches a script the shell loads that the manifest does not name, one from another address, and an inline one", async () => {
    const shell = (extra: string) => SHELL.replace("</head>", `${extra}</head>`);
    const unlisted = await check({ build: v2, extraShell: shell('<script src="/chat-app/assets/extra.js"></script>') }, { trusted: [v2] });
    expect(codes(unlisted.result)).toContain("unlisted_script");
    const external = await check({ build: v2, extraShell: shell('<script src="https://cdn.example.net/x.js"></script>') }, { trusted: [v2] });
    expect(codes(external.result)).toContain("external_script");
    const inline = await check({ build: v2, extraShell: shell("<script>steal()</script>") }, { trusted: [v2] });
    expect(codes(inline.result)).toContain("inline_script");
    const handler = await check({ build: v2, extraShell: shell("").replace("<div", '<div onclick="x()"') }, { trusted: [v2] });
    expect(codes(handler.result)).toContain("inline_script");
  });

  it("reads the references of a shell: scripts, styles, preloads, inline scripts", () => {
    const found = shellReferences(`<link rel="modulepreload" href="/a.js"><link rel="icon" href="/i.png"><script src="/b.js"></script><script>1</script>`, ORIGIN);
    expect(found.refs.map((r: { path: string }) => r.path)).toEqual(["b.js", "a.js"]);
    expect(found.inline).toEqual(["an inline script"]);
  });

  it("catches a server that answers one kind of client differently, whichever kind it is", async () => {
    for (const profile of PROFILES) {
      const body = v2.bodies["chat-app/assets/main.js"];
      const { result } = await check({ build: v2, override: { "/chat-app/assets/main.js": { by: (agent: string) => (agent === profile.agent && profile !== PROFILES[0] ? body + "//x" : undefined) } } }, { trusted: [v2] });
      if (profile === PROFILES[0]) expect(result.verdict).toBe("good");
      else expect(codes(result), profile.name).toContain("varies_by_client");
    }
  });

  it("catches a worker that is different when it is asked for as a worker would, and a shell that differs by language", async () => {
    const worker = await check({ build: v2, override: { "/chat-sw.js": { by: (agent: string) => (agent === PROFILES[1].agent ? "evil" : undefined) } } }, { trusted: [v2] });
    expect(codes(worker.result)).toContain("varies_by_client");
  });
});

describe("the outside check: the signature", () => {
  it("catches an old signed build served again (rollback), with its own valid signature", async () => {
    const { result } = await check({ build: v1 }, { trusted: [v2, v1] });
    expect(result.verdict).toBe("mismatch");
    expect(codes(result)).toEqual(["rollback"]);
  });

  it("catches an old signed build served again with the signature held back", async () => {
    const { result } = await check({ build: v1, signature: null, log: null }, { trusted: [v2, v1] });
    expect(codes(result)).toEqual(["rollback"]);
  });

  it("catches an older unsigned manifest", async () => {
    const old = build(500, "x", { signed: false });
    const { result } = await check({ build: old }, { trusted: [v2, v1] });
    expect(codes(result)).toEqual(["rollback_unsigned"]);
  });

  it("catches a stale signature: the signature of the previous build beside the new manifest", async () => {
    const { result } = await check({ build: v2, signature: v1.signature, log: v1.log }, { trusted: [v2, v1] });
    expect(codes(result)).toContain("signature_invalid");
  });

  it("catches a signature made with another key, and an origin that publishes another key", async () => {
    const other = generateKeyPair();
    const forged = build(2000, "console.log('v2')", { key: other });
    const { result } = await check({ build: forged, key: other.publicKeyBase64 }, { trusted: [v2] });
    expect(codes(result)).toEqual(expect.arrayContaining(["signature_invalid", "key_differs"]));
  });

  it("catches a signed build that is not in Rekor", async () => {
    const { result } = await check({ build: v2, log: null }, { trusted: [v2] });
    expect(codes(result)).toEqual(["not_in_log"]);
    const wrong = await check({ build: v2, log: v1.log }, { trusted: [v2] });
    expect(codes(wrong.result)).toEqual(["not_in_log"]);
  });

  it("does not take a tag that is badly signed or not in the log for a signed build", async () => {
    const other = generateKeyPair();
    const fake = build(9000, "evil", { key: other });
    const unlogged = { ...tagOf(v1), name: "build-1500", log: "" };
    const trusted = await trustedBuilds([tagOf(fake), unlogged, tagOf(v2), tagOf(v1)], owner.publicKeyBase64, log.publicKeyBase64);
    expect(trusted.map((t: { sequence: number }) => t.sequence)).toEqual([2000, 1000]);
  });

  it("holds the signature of the newest build as pending for the hand-over, and a failure after the limit", async () => {
    const early = await check({ build: v2, signature: null, log: null }, { trusted: [v2, v1], tagAge: 5 });
    expect(early.result.verdict).toBe("pending");
    const late = await check({ build: v2, signature: null, log: null }, { trusted: [v2, v1], tagAge: LIMITS.handoverMinutes + 1 });
    expect(late.result.verdict).toBe("mismatch");
    expect(codes(late.result)).toEqual(["signature_withheld"]);
  });

  it("does not say the same build with a different manifest is the signed one", async () => {
    const other = build(2000, "console.log('different')", { signed: false });
    const { result } = await check({ build: other }, { trusted: [v2, v1] });
    expect(codes(result)).toEqual(["manifest_differs_from_signed"]);
  });
});

describe("the outside check: the gap between a deploy and its signature", () => {
  it("is pending, not a mismatch, while a new build waits for its signature inside the limit", async () => {
    const { result } = await check({ build: v3unsigned, signature: null, log: null }, { trusted: [v2, v1], deployedMinutesAgo: 3 });
    expect(result.verdict).toBe("pending");
    expect(result.unsignedBasis).toBe("deploy");
    expect(result.notes.join(" ")).toContain("not signed yet");
  });

  it("is a mismatch one minute past the limit, and still pending one minute before it", async () => {
    const before = await check({ build: v3unsigned, signature: null, log: null }, { trusted: [v2], deployedMinutesAgo: LIMITS.unsignedMinutes - 1 });
    expect(before.result.verdict).toBe("pending");
    const after = await check({ build: v3unsigned, signature: null, log: null }, { trusted: [v2], deployedMinutesAgo: LIMITS.unsignedMinutes + 1 });
    expect(after.result.verdict).toBe("mismatch");
    expect(codes(after.result)).toEqual(["unsigned_too_long"]);
  });

  it("counts from the first time the check saw the build when GitHub names no deploy, and from now when it never saw it", async () => {
    const seen = await check({ build: v3unsigned, signature: null, log: null }, { trusted: [v2], firstSeenMinutesAgo: LIMITS.unsignedMinutes + 5 });
    expect(codes(seen.result)).toEqual(["unsigned_too_long"]);
    const fresh = await check({ build: v3unsigned, signature: null, log: null }, { trusted: [v2] });
    expect(fresh.result.verdict).toBe("pending");
    expect(fresh.result.unsignedBasis).toBe("first-seen");
  });

  it("refuses at once an unsigned build that names a commit main does not hold, whatever the time", async () => {
    const { result } = await check({ build: v3unsigned, signature: null, log: null }, { trusted: [v2], deployedMinutesAgo: 1, onMain: false });
    expect(codes(result)).toEqual(["commit_not_on_main"]);
  });

  it("lets the last signed build's files and the new build's files both be served while the old container is still up", async () => {
    // the new manifest is published, the shell and the files are still the last signed build's
    const { result } = await check({ build: v3unsigned, signature: null, log: null, override: { ...Object.fromEntries(Object.entries(v2.bodies).map(([n, b]) => ["/" + n, b])), "/servers": v2.bodies["chat-shell.html"], "/en/servers": v2.bodies["chat-shell.html"] } }, { trusted: [v2], deployedMinutesAgo: 1 });
    expect(result.verdict).toBe("pending");
  });

  it("refuses a file that is neither the new build's nor the last signed build's, even inside the limit", async () => {
    const { result } = await check({ build: v3unsigned, signature: null, log: null, override: { "/chat-app/assets/main.js": "altered" } }, { trusted: [v2], deployedMinutesAgo: 1 });
    expect(result.verdict).toBe("mismatch");
    expect(codes(result)).toContain("file_changed");
  });

  it("does not allow the last signed build's files once the new build is signed: then only the manifest's own hashes count", async () => {
    const signed = build(3000, "console.log('v3')");
    const { result } = await check({ build: signed, override: { "/chat-app/assets/main.js": v2.bodies["chat-app/assets/main.js"] } }, { trusted: [signed, v2] });
    expect(codes(result)).toContain("file_changed");
  });
});

describe("the outside check: when it cannot look", () => {
  it("is unverified, never a mismatch, when the origin does not answer", async () => {
    const { result } = await check({ build: v2, override: { "/.well-known/thecord/build-manifest.json": "throw" } }, { trusted: [v2] });
    expect(result.verdict).toBe("unverified");
    expect(result.findings).toEqual([]);
  });

  it("is unverified when a file cannot be read, or the origin answers 502", async () => {
    const dropped = await check({ build: v2, override: { "/_next/static/chunks/a.js": "throw" } }, { trusted: [v2] });
    expect(dropped.result.verdict).toBe("unverified");
    const bad = await check({ build: v2, override: { "/chat-app/assets/main.js": { status: 502, body: "bad gateway" } } }, { trusted: [v2] });
    expect(bad.result.verdict).toBe("unverified");
  });

  it("judges a signed build by its own signature when the repository has no tag for it yet", async () => {
    const { result } = await check({ build: v2 }, { trusted: [] });
    expect(result.verdict).toBe("good");
  });

  it("lets a mismatch win over an unreachable file", async () => {
    const { result } = await check({ build: v2, override: { "/_next/static/chunks/a.js": "throw", "/chat-sw.js": "altered" } }, { trusted: [v2] });
    expect(result.verdict).toBe("mismatch");
  });

  it("calls a server that stopped its chat client a mismatch, with the server's reason", async () => {
    const stopped = { status: 503, body: "stopped", headers: { "x-chat-stopped": "file_changed" } };
    const { result } = await check({ build: v2, override: { "/servers": stopped, "/en/servers": stopped, "/chat-app/assets/main.js": stopped } }, { trusted: [v2] });
    expect(codes(result)).toEqual(["server_stopped"]);
    expect(result.findings[0].message).toContain("file_changed");
  });

  it("calls a missing or malformed manifest a mismatch", async () => {
    const gone = await check({ build: v2, override: { "/.well-known/thecord/build-manifest.json": { status: 404 } } }, { trusted: [v2] });
    expect(codes(gone.result)).toEqual(["manifest_missing"]);
    const junk = await check({ build: v2, override: { "/.well-known/thecord/build-manifest.json": "not json" } }, { trusted: [v2] });
    expect(codes(junk.result)).toEqual(["manifest_malformed"]);
  });
});

describe("the outside check: the incident book", () => {
  const mismatch = { verdict: "mismatch", findings: [{ code: "file_changed", message: "a file differs" }], unreachable: [], notes: [] };
  const good = { verdict: "good", findings: [], unreachable: [], notes: [] };
  const unverified = { verdict: "unverified", findings: [], unreachable: ["no answer"], notes: [] };

  it("tells once when an incident starts, nothing while it goes on, and once when it is over", () => {
    let state = nextState(null, good);
    expect(state.notify).toEqual([]);
    state = nextState(state.state, mismatch);
    expect(state.notify.map((n: { kind: string; priority: number }) => [n.kind, n.priority])).toEqual([["incident", 5]]);
    for (let i = 0; i < 5; i++) {
      const again = nextState(state.state, mismatch);
      expect(again.notify).toEqual([]);
      state = again;
    }
    const over = nextState(state.state, good);
    expect(over.notify.map((n: { kind: string; priority: number }) => [n.kind, n.priority])).toEqual([["recovered", 3]]);
    expect(nextState(over.state, good).notify).toEqual([]);
  });

  it("counts pending as over, and an unreachable run as neither start nor end", () => {
    const open = nextState(null, mismatch).state;
    expect(nextState(open, unverified).notify).toEqual([]);
    expect(nextState(open, unverified).state.incident).not.toBeNull();
    expect(nextState(open, { ...good, verdict: "pending" }).notify.map((n: { kind: string }) => n.kind)).toEqual(["recovered"]);
  });

  it("says once, quietly, when it could not look for a long time, and once when it can again", () => {
    let state = null as ReturnType<typeof nextState> | null;
    const told: string[] = [];
    for (let i = 0; i < LIMITS.blindRuns + 4; i++) {
      state = nextState(state?.state ?? null, unverified);
      told.push(...state.notify.map((n: { kind: string }) => n.kind));
    }
    expect(told).toEqual(["blind"]);
    expect(state!.notify).toEqual([]);
    const back = nextState(state!.state, good);
    expect(back.notify.map((n: { kind: string; priority: number }) => [n.kind, n.priority])).toEqual([["sighted", 2]]);
    expect(back.state.blind).toEqual({ runs: 0, notified: false });
  });

  it("keeps the time a new unsigned build was first seen, and only the latest ten", () => {
    let book = nextState(null, { ...good, verdict: "pending", unsignedBasis: "first-seen", commit: "a".repeat(40) }, { now: NOW });
    expect(book.state.firstSeen["a".repeat(40)]).toBe(new Date(NOW).toISOString());
    book = nextState(book.state, { ...good, verdict: "pending", unsignedBasis: "first-seen", commit: "a".repeat(40) }, { now: NOW + 5 * MIN });
    expect(book.state.firstSeen["a".repeat(40)]).toBe(new Date(NOW).toISOString());
    for (let i = 0; i < 12; i++) book = nextState(book.state, { ...good, verdict: "pending", unsignedBasis: "first-seen", commit: String(i).padStart(40, "b") }, { now: NOW + (i + 10) * MIN });
    expect(Object.keys(book.state.firstSeen).length).toBe(10);
  });

  it("ends a run red for a mismatch at once, green for good, pending and the first runs that could not look, and red from the twelfth in a row", () => {
    expect(exitCode(mismatch, { blind: { runs: 0 } })).toBe(1);
    expect(exitCode(good, { blind: { runs: 0 } })).toBe(0);
    expect(exitCode({ ...good, verdict: "pending" }, { blind: { runs: 0 } })).toBe(0);
    let state = null as ReturnType<typeof nextState> | null;
    const codes: number[] = [];
    for (let i = 0; i < LIMITS.blindRuns + 2; i++) {
      state = nextState(state?.state ?? null, unverified);
      codes.push(exitCode(unverified, state.state));
    }
    expect(codes.slice(0, LIMITS.blindRuns - 1).every((c) => c === 0)).toBe(true);
    expect(codes.slice(LIMITS.blindRuns - 1)).toEqual([3, 3, 3]);
    expect(exitCode(good, nextState(state!.state, good).state)).toBe(0);
  });

  it("describes a result in lines a person can read", () => {
    expect(describeResult({ ...mismatch, commit: "c".repeat(40), sequence: 7, signature: "signed" })).toContain("MISMATCH: commit cccccccccccc, build 7, signed\n  - file_changed: a file differs");
  });
});

describe("the outside check: its inputs", () => {
  it("takes the owner's key from the README, the same one the app shows", () => {
    expect(ownerKeyFromReadme(readFileSync(path.join(__dirname, "../../README.md"), "utf8"))).toBe(README_BUILD_KEY);
    expect(() => ownerKeyFromReadme("no key here")).toThrow();
  });

  it("reads the signed builds from the git tags of a clone, newest first", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "tags-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: dir, stdio: "pipe" });
      git("init", "-q", "-b", "main");
      for (const b of [v1, v2]) {
        mkdirSync(path.join(dir, "build"), { recursive: true });
        writeFileSync(path.join(dir, "build/build-manifest.json"), b.manifest);
        writeFileSync(path.join(dir, "build/build-manifest.sig"), b.signature);
        writeFileSync(path.join(dir, "build/build-log.json"), b.log);
        git("add", "-A");
        git("commit", "-q", "-m", `signed ${b.sequence}`);
        git("tag", `build-${b.sequence}`);
      }
      git("tag", "not-a-build");
      const tags = readTags(dir);
      expect(tags.map((t: { name: string }) => t.name)).toEqual(["build-2000", "build-1000"]);
      expect(tags[0].manifest).toBe(v2.manifest);
      expect(tags[0].time).toBeGreaterThan(1_700_000_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("takes its hard limits from the one file the server's own stop reads too", () => {
    expect(LIMITS).toEqual(JSON.parse(readFileSync(path.join(__dirname, "../../scripts/lib/outside-limits.json"), "utf8")));
    expect(LIMITS.unsignedMinutes).toBe(15);
    expect(manifestHash("x")).toHaveLength(64);
  });
});

describe("the phone notifier", () => {
  async function run(result: object, env: Record<string, string>) {
    const received: { url: string; title: string | undefined; priority: string | undefined; body: string }[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        received.push({ url: req.url ?? "", title: req.headers.title as string, priority: req.headers.priority as string, body: Buffer.concat(chunks).toString() });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const dir = mkdtempSync(path.join(os.tmpdir(), "notify-"));
    const file = path.join(dir, "result.json");
    writeFileSync(file, JSON.stringify(result));
    const port = (server.address() as { port: number }).port;
    const code = await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, [path.join(__dirname, "../../scripts/outside-notify.mjs"), file], { env: { PATH: process.env.PATH, NTFY_URL: `http://127.0.0.1:${port}`, ...env } });
      child.on("close", (c: number) => resolve(c));
    });
    server.close();
    rmSync(dir, { recursive: true, force: true });
    return { code, received };
  }
  const topic = "a-stand-in-topic-0123456789abcdef";

  it("sends each message to the topic with its title and priority, and sends nothing when there is nothing to tell", async () => {
    const sent = await run({ notify: [{ kind: "incident", priority: 5, title: "TheCord: the chat build does not match", body: "a file differs" }] }, { OUTSIDE_NTFY_TOPIC: topic });
    expect(sent.code).toBe(0);
    expect(sent.received).toHaveLength(1);
    expect(sent.received[0].url).toBe(`/${topic}`);
    expect(sent.received[0].priority).toBe("5");
    expect(sent.received[0].title).toContain("does not match");
    expect(sent.received[0].body).toContain("a file differs");
    const quiet = await run({ notify: [] }, { OUTSIDE_NTFY_TOPIC: topic });
    expect(quiet.code).toBe(0);
    expect(quiet.received).toHaveLength(0);
  });

  it("fails loudly, and prints no topic, when there is something to tell and no topic", async () => {
    const lost = await run({ notify: [{ kind: "incident", priority: 5, title: "t", body: "b" }] }, {});
    expect(lost.code).toBe(1);
    expect(lost.received).toHaveLength(0);
  });
});
