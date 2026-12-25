// The outside check: what a watcher on GitHub's machines (.github/workflows/outside-check.yml) does to decide whether the chat
// origin serves the build its owner signed. It fetches what the origin really serves, with several sets of request headers, and
// compares it with a build that carries the owner's signature (checked against the key in this repository, never the one the
// origin hands out) and an entry in Sigstore's public Rekor log. Everything that touches the network is passed in, so the tests
// run every case with no network. docs/build-verification.md ("The outside check") says what it can and cannot see.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { integrityOf, manifestHash, verifyManifest } from "./manifest.mjs";
import { REKOR_PUBLIC_KEY, explainBuildLog, verifyBuildLog } from "./rekor.mjs";

/** The hard limits, one file for the watcher and for the server's own stop (src/lib/build-stop.ts). */
export const LIMITS = JSON.parse(readFileSync(new URL("./outside-limits.json", import.meta.url), "utf8"));

const MINUTE = 60_000;
export const WELL_KNOWN = "/.well-known/thecord/";

/** The owner's public key as the README prints it. The README is the repository's copy; the origin is never asked. */
export function ownerKeyFromReadme(readme) {
  const match = /^(MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=)$/m.exec(readme);
  if (!match) throw new Error("the README holds no owner key");
  return match[1];
}

// ---------------------------------------------------------------------------------------------------------------------------
// Requests. A server that wants to hide altered code from a watcher can look at who asks, so the watcher asks the way a few
// different browsers do and the answers are compared with each other. What it cannot copy is listed in the docs.
export const PROFILES = [
  {
    name: "desktop",
    agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
    language: "sv-SE,sv;q=0.9,en;q=0.8",
  },
  {
    name: "phone",
    agent: "Mozilla/5.0 (Android 15; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0",
    language: "en-GB,en;q=0.7",
  },
  {
    name: "monitor",
    agent: "TheCord-outside-check (+https://github.com/konrad-dahl/TheCord)",
    language: "en",
  },
];

/** The headers a browser sends for one kind of request. kind: page, script, style, worker, file. */
export function requestHeaders(profile, kind, origin) {
  const base = { "User-Agent": profile.agent, "Accept-Language": profile.language, "Cache-Control": "no-cache", Pragma: "no-cache" };
  if (kind === "page") {
    return { ...base, Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Upgrade-Insecure-Requests": "1", "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none", "Sec-Fetch-User": "?1" };
  }
  const referer = { Referer: `${origin}/servers`, "Sec-Fetch-Site": "same-origin" };
  if (kind === "script") return { ...base, ...referer, Accept: "*/*", "Sec-Fetch-Dest": "script", "Sec-Fetch-Mode": "cors" };
  if (kind === "style") return { ...base, ...referer, Accept: "text/css,*/*;q=0.1", "Sec-Fetch-Dest": "style", "Sec-Fetch-Mode": "cors" };
  if (kind === "worker") return { ...base, Accept: "*/*", "Service-Worker": "script", "Sec-Fetch-Dest": "serviceworker", "Sec-Fetch-Mode": "same-origin", "Sec-Fetch-Site": "same-origin" };
  return { ...base, ...referer, Accept: "*/*", "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors" };
}

/** What kind of request a browser makes for a file of the manifest. */
export function kindOf(name) {
  if (name === "chat-sw.js" || name === "push-sw.js") return "worker";
  if (name.endsWith(".js")) return "script";
  if (name.endsWith(".css")) return "style";
  return "file";
}

/**
 * A fetch that never throws: the body's hash and status, or the reason it could not be read. The chat origin sends the files of
 * public/ that the chat client never loads (the site's icons and pictures) to the main origin with a redirect; that one redirect,
 * to the same path on the main origin, is followed and the answer of the main origin is what is hashed. Any other redirect is an answer.
 */
export async function fetchOne(fetchImpl, url, headers, { timeoutMs = 30_000, mainOrigin = null } = {}) {
  try {
    let response = await fetchImpl(url, { headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    let via = null;
    if ([301, 302, 307, 308].includes(response.status) && mainOrigin) {
      const wanted = new URL(url);
      const target = response.headers.get("location") ? new URL(response.headers.get("location"), url) : null;
      if (target && target.origin === mainOrigin && target.pathname === wanted.pathname && target.search === wanted.search) {
        via = mainOrigin;
        response = await fetchImpl(target.href, { headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
      }
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    return {
      state: response.status >= 500 && !response.headers.get("x-chat-stopped") ? "error" : "ok",
      status: response.status,
      stopped: response.headers.get("x-chat-stopped") || null,
      hash: integrityOf(bytes),
      text: bytes.length < 600_000 ? bytes.toString("utf8") : "",
      contentType: response.headers.get("content-type") ?? "",
      via,
    };
  } catch (error) {
    return { state: "error", status: 0, reason: String(error?.cause?.code ?? error?.message ?? error) };
  }
}

async function pool(items, size, work) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        await work(item);
      }
    }),
  );
}

/** What the shell loads: every script and stylesheet reference, and whether it has an inline script. */
export function shellReferences(html, origin) {
  const found = { refs: [], inline: [] };
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(match[1]);
    if (src) found.refs.push({ tag: "script", url: src[1] });
    else found.inline.push("an inline script");
  }
  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1]?.toLowerCase() ?? "";
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1];
    if (href && /stylesheet|modulepreload|preload|prefetch/.test(rel)) found.refs.push({ tag: `link ${rel}`, url: href });
  }
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) found.inline.push("an inline event handler");
  if (/<iframe|<object|<embed|<base\b/i.test(html)) found.inline.push("a frame, object or base tag");
  found.refs = found.refs.map((ref) => {
    try {
      const url = new URL(ref.url, origin + "/servers");
      return { ...ref, absolute: url.href, sameOrigin: url.origin === origin, path: url.pathname.replace(/^\//, "") };
    } catch {
      return { ...ref, absolute: ref.url, sameOrigin: false, path: "" };
    }
  });
  return found;
}

/**
 * Everything the origin serves that the check needs, asked as a browser would. `served.files[name]` is the desktop profile's
 * answer for every file the manifest names; `served.spread` holds what the other profiles got for the shell, the worker, the
 * published files and every file the shell loads.
 */
export async function gatherServed({ origin, mainOrigin = null, fetchImpl = fetch, concurrency = 4, pages = ["/servers", "/en/servers"] }) {
  const get = (profile, kind, pathname) => fetchOne(fetchImpl, origin + pathname, requestHeaders(profile, kind, origin), { mainOrigin });
  const desktop = PROFILES[0];
  const published = {};
  for (const [key, file] of [["manifest", "build-manifest.json"], ["signature", "build-manifest.sig"], ["key", "build-key"], ["log", "build-log.json"]]) {
    published[key] = await get(desktop, "file", `${WELL_KNOWN}${file}`);
  }
  const served = { origin, published, shells: [], files: {}, spread: [], references: [], inline: [], otherNames: [] };
  let manifest = null;
  try {
    manifest = published.manifest.state === "ok" && published.manifest.status === 200 ? JSON.parse(published.manifest.text) : null;
  } catch {
    manifest = null;
  }
  for (const pathname of pages) served.shells.push({ pathname, profile: desktop.name, ...(await get(desktop, "page", pathname)) });
  const shell = served.shells.find((entry) => entry.state === "ok" && entry.text);
  const refs = shell ? shellReferences(shell.text, origin) : { refs: [], inline: [] };
  served.references = refs.refs;
  served.inline = refs.inline;
  const names = manifest && typeof manifest.files === "object" && manifest.files ? Object.keys(manifest.files) : [];
  await pool(names, concurrency, async (name) => {
    served.files[name] = await get(desktop, kindOf(name), "/" + name);
  });
  // Files the shell names that the manifest does not: fetched too, so a report can say what they are
  for (const ref of refs.refs) {
    if (ref.sameOrigin && ref.path && !names.includes(ref.path)) {
      served.otherNames.push(ref.path);
      served.files[ref.path] = await get(desktop, ref.tag.startsWith("script") ? "script" : "file", "/" + ref.path);
    }
  }
  // The other ways of asking
  const spreadTargets = [
    ...["/servers", "/en/servers"].map((pathname) => ({ id: pathname, kind: "page", pathname })),
    ...Object.keys(published).map((key) => ({ id: `published:${key}`, kind: "file", pathname: `${WELL_KNOWN}${{ manifest: "build-manifest.json", signature: "build-manifest.sig", key: "build-key", log: "build-log.json" }[key]}` })),
    { id: "chat-sw.js", kind: "worker", pathname: "/chat-sw.js" },
    ...refs.refs.filter((ref) => ref.sameOrigin && ref.path).map((ref) => ({ id: ref.path, kind: ref.tag.startsWith("script") ? "script" : ref.tag.includes("stylesheet") ? "style" : "file", pathname: "/" + ref.path })),
  ];
  for (const profile of PROFILES.slice(1)) {
    await pool(spreadTargets, concurrency, async (target) => {
      served.spread.push({ id: target.id, profile: profile.name, ...(await get(profile, target.kind, target.pathname)) });
    });
  }
  // The desktop answers to the same targets, for the comparison
  const desktopAnswers = {};
  for (const target of spreadTargets) {
    if (target.id.startsWith("published:")) desktopAnswers[target.id] = published[target.id.slice(10)];
    else if (target.kind === "page") desktopAnswers[target.id] = served.shells.find((entry) => entry.pathname === target.pathname);
    else desktopAnswers[target.id] = served.files[target.id] ?? (await get(desktop, target.kind, target.pathname));
  }
  served.desktop = desktopAnswers;
  return served;
}

// ---------------------------------------------------------------------------------------------------------------------------
/** The builds the repository's tags hold that verify: signed by the key, in the log. Newest sequence first. */
export async function trustedBuilds(rawTags, key, rekorKey = REKOR_PUBLIC_KEY) {
  const out = [];
  for (const tag of rawTags) {
    if (!tag.manifest || !tag.signature || !tag.log) continue;
    if (!verifyManifest(tag.manifest, tag.signature, key)) continue;
    if ((await verifyBuildLog(tag.log, { manifest: tag.manifest, key }, rekorKey)) !== "valid") continue;
    let parsed;
    try {
      parsed = JSON.parse(tag.manifest);
    } catch {
      continue;
    }
    out.push({ name: tag.name, sequence: Number(parsed.sequence), commit: parsed.commit, hash: manifestHash(tag.manifest), time: tag.time, files: parsed.files });
  }
  return out.sort((a, b) => b.sequence - a.sequence);
}

const finding = (code, message, extra = {}) => ({ code, message, ...extra });
const ago = (ms) => `${Math.max(0, Math.round(ms / MINUTE))} min`;

/**
 * The verdict. `served` is gatherServed's answer, `trusted` the verified tags (newest first), `key` the owner's key,
 * `commitOnMain(manifest)` the check that the manifest names a commit of main with its own time, `startedAt(commit)` when GitHub
 * says the build was deployed (or null), `firstSeen(commit)` when this watcher first saw it. Returns one of
 *   good, pending, mismatch (findings say what), unverified (a network, GitHub or Rekor failure: never an alert by itself).
 */
export async function assess({ served, trusted, key, rekorKey = REKOR_PUBLIC_KEY, now = Date.now(), commitOnMain, startedAt = () => null, firstSeen = () => null }) {
  const findings = [];
  const unreachable = [];
  const notes = [];
  const result = (verdict, extra = {}) => ({ verdict, findings, unreachable, notes, ...extra });
  const { published } = served;

  // A server that has stopped its own chat client says so in a header: that is the finding, the reason is the server's
  const stopped = [served.published.manifest, ...served.shells, ...Object.values(served.files)].find((entry) => entry?.stopped);
  if (stopped) {
    findings.push(finding("server_stopped", `the server has stopped serving the chat client itself (${stopped.stopped})`));
    return result("mismatch");
  }
  if (published.manifest.state === "error") {
    unreachable.push(`the chat origin did not answer for the manifest (${published.manifest.reason ?? `status ${published.manifest.status}`})`);
    return result("unverified");
  }
  if (published.manifest.status !== 200) {
    findings.push(finding("manifest_missing", `the chat origin publishes no build manifest (status ${published.manifest.status})`));
    return result("mismatch");
  }
  const manifestText = published.manifest.text;
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
    if (manifest.app !== "thecord" || typeof manifest.files !== "object" || manifest.files === null) throw new Error("shape");
  } catch {
    findings.push(finding("manifest_malformed", "the published manifest is not a TheCord build manifest"));
    return result("mismatch");
  }
  const hash = manifestHash(manifestText);
  const sequence = Number(manifest.sequence);
  const latest = trusted[0] ?? null;
  const summary = { commit: manifest.commit, sequence, manifestHash: hash, latestSigned: latest ? { sequence: latest.sequence, commit: latest.commit } : null };

  // 1. What the origin says about itself: its key must be ours, its signature and log entry must check
  const publishedKey = published.key.status === 200 ? published.key.text.trim() : null;
  if (publishedKey && publishedKey !== key) findings.push(finding("key_differs", "the key the origin publishes is not the owner's key in the repository"));
  let signature = "unsigned";
  if (published.signature.state === "error") unreachable.push("the signature could not be read");
  else if (published.signature.status === 200) {
    if (!verifyManifest(manifestText, published.signature.text, key)) {
      findings.push(finding("signature_invalid", "the signature the origin serves does not verify against the owner's key for the manifest it serves (a stale or foreign signature)"));
      signature = "invalid";
    } else if (published.log.state === "error") {
      unreachable.push("the log entry could not be read");
      signature = "signed-log-unread";
    } else {
      const logText = published.log.status === 200 ? published.log.text : null;
      if ((await verifyBuildLog(logText, { manifest: manifestText, key }, rekorKey)) !== "valid") {
        findings.push(finding("not_in_log", `the build is signed but its entry in Rekor's public log does not check: ${(await explainBuildLog(logText, { manifest: manifestText, key }, rekorKey)) || "no entry"}`));
        signature = "no-log";
      } else signature = "signed";
    }
  }
  summary.signature = signature;

  // 2. Where it stands against the builds the owner signed
  let state = "good";
  let allowed = (name) => [manifest.files[name]];
  const sameHash = trusted.find((build) => build.hash === hash);
  if (signature === "signed") {
    if (latest && sequence < latest.sequence) findings.push(finding("rollback", `an old signed build is served again: build ${sequence}, while the newest signed build is ${latest.sequence}`));
  } else if (signature === "unsigned") {
    if (sameHash && latest && sameHash.hash === latest.hash) {
      const since = latest.time ? now - latest.time * 1000 : null;
      if (since !== null && since > LIMITS.handoverMinutes * MINUTE) findings.push(finding("signature_withheld", `the newest build is signed (tag ${latest.name}, ${ago(since)} ago) and the origin still serves no signature for it`));
      else {
        state = "pending";
        notes.push(`the newest build is signed; its signature has not reached the origin yet${since !== null ? ` (${ago(since)} ago)` : ""}`);
      }
    } else if (sameHash) {
      findings.push(finding("rollback", `an old signed build is served again (${sameHash.name}), without its signature; the newest signed build is ${latest.sequence}`));
    } else if (latest && sequence < latest.sequence) {
      findings.push(finding("rollback_unsigned", `the origin serves build ${sequence}, older than the newest signed build ${latest.sequence}, and it is not signed`));
    } else if (latest && sequence === latest.sequence) {
      findings.push(finding("manifest_differs_from_signed", `the origin serves a manifest for build ${sequence} that is not the one the owner signed for it`));
    } else {
      const placed = commitOnMain(manifest);
      if (!placed.ok) findings.push(finding("commit_not_on_main", `an unsigned build that no public source builds: ${placed.reason}`));
      else {
        const deployed = startedAt(manifest.commit);
        const first = deployed ?? firstSeen(manifest.commit) ?? now;
        const age = now - first;
        summary.unsignedSince = new Date(first).toISOString();
        summary.unsignedBasis = deployed ? "deploy" : "first-seen";
        if (age > LIMITS.unsignedMinutes * MINUTE) findings.push(finding("unsigned_too_long", `build ${sequence} (commit ${manifest.commit.slice(0, 12)}) has been served unsigned for ${ago(age)}; the limit is ${LIMITS.unsignedMinutes} min`));
        else {
          state = "pending";
          notes.push(`build ${sequence} is new and not signed yet (${ago(age)} of ${LIMITS.unsignedMinutes} min)`);
          // The old container may still answer while the new manifest is published: a file may be the new build's or the last signed one's
          if (latest) allowed = (name) => [manifest.files[name], latest.files?.[name]].filter(Boolean);
        }
      }
    }
  }

  // 3. The files. Only when the build is one the check accepts as a candidate: a mismatch above is already the verdict, but
  // the files are still read so the report names what differs
  const differ = [];
  const missing = [];
  const pendingAnyOf = state === "pending" && signature === "unsigned" && !sameHash;
  const names = Object.keys(manifest.files);
  for (const name of names) {
    const got = served.files[name];
    if (!got) continue;
    if (got.state === "error") {
      unreachable.push(`${name}: ${got.reason ?? `status ${got.status}`}`);
      continue;
    }
    if (got.status === 404) {
      if (!pendingAnyOf) missing.push(name);
      continue;
    }
    if (got.status !== 200) {
      differ.push(`${name} (status ${got.status})`);
      continue;
    }
    if (!allowed(name).includes(got.hash)) differ.push(name);
  }
  if (differ.length) findings.push(finding("file_changed", `${differ.length} file${differ.length === 1 ? "" : "s"} the origin serves differ${differ.length === 1 ? "s" : ""} from the manifest: ${differ.slice(0, 8).join(", ")}`, { files: differ }));
  if (missing.length) findings.push(finding("file_missing", `${missing.length} file${missing.length === 1 ? "" : "s"} the manifest names ${missing.length === 1 ? "is" : "are"} not served: ${missing.slice(0, 8).join(", ")}`, { files: missing }));

  // The shell, in both languages, and everything it loads
  const shellHashes = allowed("chat-shell.html");
  for (const shell of served.shells) {
    if (shell.state === "error") unreachable.push(`${shell.pathname}: ${shell.reason ?? `status ${shell.status}`}`);
    else if (shell.status !== 200 || !shellHashes.includes(shell.hash)) findings.push(finding("shell_changed", `the chat page ${shell.pathname} is not the shell the manifest names (status ${shell.status})`, { files: [shell.pathname] }));
  }
  const listed = new Set(names.concat(pendingAnyOf && latest ? Object.keys(latest.files ?? {}) : []));
  for (const ref of served.references) {
    if (!ref.sameOrigin) findings.push(finding("external_script", `the shell loads ${ref.tag} from another address: ${ref.absolute}`, { files: [ref.absolute] }));
    else if (!listed.has(ref.path)) findings.push(finding("unlisted_script", `the shell loads ${ref.tag} /${ref.path}, which the manifest does not name`, { files: [ref.path] }));
  }
  for (const what of served.inline) findings.push(finding("inline_script", `the shell holds ${what}; the chat client has none`));

  // The answers other browsers got, against the desktop's
  const varies = [];
  for (const other of served.spread) {
    const base = served.desktop?.[other.id];
    if (!base || base.state === "error" || other.state === "error") {
      if (other.state === "error") notes.push(`${other.profile} could not read ${other.id}`);
      continue;
    }
    if (base.status !== other.status || (base.status === 200 && base.hash !== other.hash)) varies.push(`${other.id} (${other.profile})`);
  }
  if (varies.length) findings.push(finding("varies_by_client", `the origin answers different clients differently: ${varies.slice(0, 8).join(", ")}`, { files: varies }));

  if (findings.length) return result("mismatch", { ...summary });
  if (unreachable.length) return result("unverified", { ...summary });
  return result(state, { ...summary });
}

// ---------------------------------------------------------------------------------------------------------------------------
/**
 * The next state of the incident book and what to tell, after one result. Once per incident and once when it is over, and
 * a quiet low-priority note when the check could not look for a long time.
 */
export function nextState(previous, result, { now = Date.now() } = {}) {
  const commit = result.commit ?? null;
  const state = {
    incident: previous?.incident ?? null,
    blind: previous?.blind ?? { runs: 0, notified: false },
    firstSeen: { ...(previous?.firstSeen ?? {}) },
  };
  const notify = [];
  const before = JSON.stringify(state);
  if (commit && result.verdict === "pending" && result.unsignedBasis === "first-seen" && !state.firstSeen[commit]) state.firstSeen[commit] = new Date(now).toISOString();
  // Keep the book short: the last few commits only
  const seen = Object.entries(state.firstSeen).sort((a, b) => (a[1] < b[1] ? 1 : -1)).slice(0, 10);
  state.firstSeen = Object.fromEntries(seen);

  const reasons = result.findings.map((entry) => entry.message);
  if (result.verdict === "mismatch") {
    if (!state.incident) {
      state.incident = { since: new Date(now).toISOString(), codes: result.findings.map((entry) => entry.code) };
      notify.push({ kind: "incident", priority: 5, title: "TheCord: the chat build does not match", body: reasons.slice(0, 4).join("\n") });
    }
  } else if (result.verdict === "good" || result.verdict === "pending") {
    if (state.incident) {
      notify.push({ kind: "recovered", priority: 3, title: "TheCord: the chat build matches again", body: `The outside check matches again (incident since ${state.incident.since}).` });
      state.incident = null;
    }
  }
  if (result.verdict === "unverified") {
    state.blind.runs += 1;
    if (state.blind.runs >= LIMITS.blindRuns && !state.blind.notified) {
      state.blind.notified = true;
      notify.push({ kind: "blind", priority: 3, title: "TheCord: the outside check cannot look", body: `${state.blind.runs} checks in a row could not verify the chat build.\n${result.unreachable.slice(0, 3).join("\n")}` });
    }
  } else {
    if (state.blind.notified) notify.push({ kind: "sighted", priority: 2, title: "TheCord: the outside check can look again", body: "The outside check reads the chat build again." });
    state.blind = { runs: 0, notified: false };
  }
  return { state, notify, changed: JSON.stringify(state) !== before };
}

/**
 * The exit status of a run. GOOD and PENDING end green (0). A mismatch ends red at once (1). A run that could not verify ends green
 * with a warning (0) until `blindRuns` of them have come in a row, because GitHub mails the owner for every red scheduled run and
 * a bad hour at GitHub or on the network would mean one mail every five minutes; from that run on it ends red (3). `state` is the
 * incident book after this run (nextState).
 */
export function exitCode(result, state) {
  if (result.verdict === "mismatch") return 1;
  if (result.verdict === "unverified") return state.blind.runs >= LIMITS.blindRuns ? 3 : 0;
  return 0;
}

/** A short text of a result, for the log of the run and for the page that reads it. */
export function describe(result) {
  const head = { good: "GOOD", pending: "PENDING", mismatch: "MISMATCH", unverified: "UNVERIFIED" }[result.verdict];
  const lines = [`${head}: ${result.commit ? `commit ${String(result.commit).slice(0, 12)}, build ${result.sequence}` : "no manifest read"}${result.signature ? `, ${result.signature}` : ""}`];
  for (const entry of result.findings) lines.push(`  - ${entry.code}: ${entry.message}`);
  for (const entry of result.unreachable) lines.push(`  - could not check: ${entry}`);
  for (const entry of result.notes) lines.push(`  - ${entry}`);
  return lines.join("\n");
}

/** sha256 of a string, hex: used to name the incident in a log without printing a secret. */
export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
