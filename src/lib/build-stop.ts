import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import limits from "../../scripts/lib/outside-limits.json";
import { README_BUILD_KEY } from "./build-key";
import { chatSplit } from "./chat-origin";
import { manifestDir } from "./build-manifest";

/**
 * The server's own stop (docs/build-verification.md, "The server's own stop"). At start and every minute the server compares the
 * files it would send to a browser (everything under public/ and under the build's static folder, which are the files the build
 * manifest lists) with the manifest of the build it was made from, and compares that manifest with the one the owner signed (the
 * signature and its entry in Rekor's public log, checked offline against the owner's key). On a difference it stops serving the chat
 * client on the chat origin (src/proxy.ts) and says so in a page; the API and the main site stay up; it serves again by itself when
 * the files match again.
 *
 * Between a deploy and its signature there are minutes in which the new manifest has no signature yet. That is `pending`, for at most
 * `unsignedMinutes` counted from the moment the deploy put the manifest in the published folder (the file's own time, which a restart
 * cannot reset); after that the server stops, so an unsigned build is never a door. The deploy also puts the new manifest in the
 * published folder a little before the new container takes over, so for at most `swapMinutes` the old container sees a manifest that is
 * not the one it was built with (`transition`); after that it stops too. The limits live in scripts/lib/outside-limits.json, the file
 * the outside watcher reads. Whoever controls the server can switch this off: it is a stop for the faults and attacks that stop short of
 * that, and the outside watcher is what notices a server that no longer stops.
 */
export const LIMITS = limits;

export type StopReason =
  | "files_differ"
  | "signature_invalid"
  | "not_in_log"
  | "unsigned_too_long"
  | "transition_too_long"
  | "manifest_missing"
  | "manifest_unreadable";

export type BuildStopState =
  | { status: "off"; checkedAt: number }
  | { status: "ok"; checkedAt: number; commit: string; sequence: number }
  | { status: "pending"; checkedAt: number; why: "unsigned" | "transition"; minutesLeft: number; commit: string }
  | { status: "stopped"; checkedAt: number; reason: StopReason; detail: string; since: number };

export interface BuildStopOptions {
  /** The folder the published manifest, signature and log entry are read from (BUILD_MANIFEST_DIR). */
  publishedDir: string;
  /** The manifest the image was built with. Without it the published one stands in for it. */
  ownManifestFile?: string;
  publicDir: string;
  staticDir: string;
  /** The owner's public key (base64 of its SPKI). */
  key: string;
  /** Rekor's key, when it is not Sigstore's (a local copy's own log). */
  rekorKey?: string;
  now?: number;
  /** Whether a missing manifest is a fault (production) or just a build with nothing to compare (development). */
  requireManifest?: boolean;
}

const MINUTE = 60_000;

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha384");
  await new Promise<void>((resolve, reject) => {
    createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", resolve);
  });
  return "sha384-" + hash.digest("base64");
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full)));
    else out.push(full);
  }
  return out;
}

/** Every file the browser can be sent, as the manifest names it: `_next/static/...` and the paths under public/. */
async function filesOnDisk(publicDir: string, staticDir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const add = async (dir: string, prefix: string) => {
    const files = await filesUnder(dir);
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < files.length) {
          const file = files[next++];
          out[prefix + path.relative(dir, file).split(path.sep).join(path.posix.sep)] = await hashFile(file);
        }
      }),
    );
  };
  await add(staticDir, "_next/static/");
  await add(publicDir, "");
  return out;
}

/** The worker's own check of a log entry (public/chat-sw.js), loaded from the very file the browsers get, after that file hashed as signed. */
function logChecker(publicDir: string): (log: string, manifest: string, key: string, rekorKey?: string) => Promise<boolean> {
  const load = createRequire(path.join(publicDir, "x.js"));
  return async (log, manifest, key, rekorKey) => {
    const worker = load(path.join(publicDir, "chat-sw.js")) as { verifyBuildLog: (log: string, build: { manifest: string; key: string }, crypto: Crypto, rekorKey?: string) => Promise<string> };
    return (await worker.verifyBuildLog(log, { manifest, key }, globalThis.crypto, rekorKey)) === "valid";
  };
}

async function read(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

function signatureVerifies(manifest: string, signature: string, key: string): boolean {
  try {
    return verify(null, Buffer.from(manifest, "utf8"), createPublicKey({ key: Buffer.from(key.trim(), "base64"), format: "der", type: "spki" }), Buffer.from(signature.trim(), "base64"));
  } catch {
    return false;
  }
}

/** One look at the files and the signature: the state the server is in now. */
export async function evaluateBuild(options: BuildStopOptions): Promise<BuildStopState> {
  const now = options.now ?? Date.now();
  const stopped = (reason: StopReason, detail: string): BuildStopState => ({ status: "stopped", checkedAt: now, reason, detail, since: now });
  // The owner's way out of a stop that is a false alarm: a file named stop-off in the published folder. Whoever can write that folder
  // can also change the manifest, so it widens nothing; the outside watcher keeps looking whatever this says.
  if ((await read(path.join(options.publishedDir, "stop-off"))) !== null) return { status: "off", checkedAt: now };
  const publishedFile = path.join(options.publishedDir, "build-manifest.json");
  const published = await read(publishedFile);
  if (published === null) {
    return options.requireManifest === false ? { status: "off", checkedAt: now } : stopped("manifest_missing", "the build's manifest is not there");
  }
  let publishedAt: number;
  let manifest: { commit?: string; sequence?: number; files?: Record<string, string> };
  try {
    publishedAt = (await stat(publishedFile)).mtimeMs;
    manifest = JSON.parse(published);
    if (!manifest.files || typeof manifest.files !== "object") throw new Error("shape");
  } catch {
    return stopped("manifest_unreadable", "the build's manifest is not a manifest");
  }
  const own = options.ownManifestFile ? await read(options.ownManifestFile) : null;
  const ownText = own ?? published;
  let ownManifest = manifest;
  if (own !== null && own !== published) {
    try {
      ownManifest = JSON.parse(own);
    } catch {
      return stopped("manifest_unreadable", "the manifest this build was made with is not a manifest");
    }
  }
  const commit = String(manifest.commit ?? "");

  // The files the server would send against the manifest this build was made with
  const disk = await filesOnDisk(options.publicDir, options.staticDir);
  const wanted = ownManifest.files ?? {};
  const differ = Object.keys(wanted).filter((name) => name in disk && disk[name] !== wanted[name]);
  const missing = Object.keys(wanted).filter((name) => !(name in disk));
  const extra = Object.keys(disk).filter((name) => !(name in wanted));
  if (differ.length + missing.length + extra.length > 0) {
    const names = [...differ.map((n) => `${n} (changed)`), ...missing.map((n) => `${n} (missing)`), ...extra.map((n) => `${n} (not in the manifest)`)];
    return stopped("files_differ", names.slice(0, 5).join(", ") + (names.length > 5 ? `, and ${names.length - 5} more` : ""));
  }

  // The manifest of the build against the one the deploy published
  const age = (now - publishedAt) / MINUTE;
  if (ownText !== published) {
    return age <= limits.swapMinutes
      ? { status: "pending", checkedAt: now, why: "transition", minutesLeft: Math.ceil(limits.swapMinutes - age), commit }
      : stopped("transition_too_long", `the published manifest is not this build's, for ${Math.round(age)} minutes`);
  }

  // The signature, put beside the manifest by the owner's workflow once the build has been rebuilt from source and logged
  const signature = await read(path.join(options.publishedDir, "build-manifest.sig"));
  if (signature === null || signature.trim() === "") {
    return age <= limits.unsignedMinutes
      ? { status: "pending", checkedAt: now, why: "unsigned", minutesLeft: Math.ceil(limits.unsignedMinutes - age), commit }
      : stopped("unsigned_too_long", `the build has had no signature for ${Math.round(age)} minutes; the limit is ${limits.unsignedMinutes}`);
  }
  if (!signatureVerifies(published, signature, options.key)) return stopped("signature_invalid", "the signature does not verify against the owner's key");
  const logText = await read(path.join(options.publishedDir, "build-log.json"));
  const logged = logText !== null && (await logChecker(options.publicDir)(logText, published, options.key, options.rekorKey).catch(() => false));
  if (!logged) return stopped("not_in_log", "the build is signed but its entry in the public log does not check");
  return { status: "ok", checkedAt: now, commit, sequence: Number(manifest.sequence) };
}

// ---------------------------------------------------------------------------------------------------------------------------
// The running server: one state, shared by the start-up check, the minute timer and the proxy (which may be a separate module graph in the same process).
interface Holder {
  state: BuildStopState | null;
  running: Promise<BuildStopState> | null;
  timer: ReturnType<typeof setInterval> | null;
  stoppedSince: number | null;
}
const HOLDER = Symbol.for("thecord.buildStop");
function holder(): Holder {
  const slot = globalThis as unknown as Record<symbol, Holder | undefined>;
  return (slot[HOLDER] ??= { state: null, running: null, timer: null, stoppedSince: null });
}

/** The folders and the key of this running server. The static folder follows next.config.ts's distDir. */
export function serverOptions(env: Record<string, string | undefined> = process.env): BuildStopOptions {
  const cwd = process.cwd();
  return {
    publishedDir: manifestDir(env),
    ownManifestFile: path.join(/* turbopackIgnore: true */ cwd, "build-manifest", "build-manifest.json"),
    publicDir: path.join(/* turbopackIgnore: true */ cwd, "public"),
    staticDir: path.join(/* turbopackIgnore: true */ cwd, env.THECORD_BUILD_TEST_DIR || ".next", "static"),
    key: env.BUILD_MANIFEST_PUBLIC_KEY?.trim() || README_BUILD_KEY,
    rekorKey: env.BUILD_LOG_KEY?.trim() || undefined,
    requireManifest: env.NODE_ENV === "production",
  };
}

/** Whether the stop applies to this process at all: the chat origin is on. */
export function stopApplies(env: Record<string, string | undefined> = process.env): boolean {
  return chatSplit(env) !== null;
}

/** Looks now and stores the answer. A look that fails for a reason of its own (the folder cannot be read) is a stop: nothing is compared, so nothing is vouched for. */
export async function refreshBuildStop(env: Record<string, string | undefined> = process.env, options?: BuildStopOptions): Promise<BuildStopState> {
  const h = holder();
  if (h.running) return h.running;
  h.running = (async () => {
    let state: BuildStopState;
    try {
      state = stopApplies(env) ? await evaluateBuild(options ?? serverOptions(env)) : { status: "off", checkedAt: Date.now() };
    } catch (error) {
      state = { status: "stopped", checkedAt: Date.now(), reason: "manifest_unreadable", detail: `the check itself failed: ${String((error as Error)?.message ?? error).slice(0, 120)}`, since: Date.now() };
    }
    const before = h.state;
    if (state.status === "stopped") {
      state = { ...state, since: before?.status === "stopped" ? before.since : state.since };
      if (before?.status !== "stopped") console.error(`[build-stop] the chat client is stopped: ${state.reason}: ${state.detail}`);
    } else if (before?.status === "stopped") console.warn("[build-stop] the files match again: the chat client is served again");
    else if (state.status === "pending" && before?.status !== "pending") console.warn(`[build-stop] ${state.why === "unsigned" ? "the build has no signature yet" : "the published manifest is not this build's"}: ${state.minutesLeft} min left`);
    h.state = state;
    return state;
  })().finally(() => {
    h.running = null;
  });
  return h.running;
}

/** Start-up (src/instrumentation.ts): the first look, and one every minute. */
export function startBuildStop(env: Record<string, string | undefined> = process.env): void {
  const h = holder();
  if (h.timer) return;
  void refreshBuildStop(env);
  h.timer = setInterval(() => void refreshBuildStop(env), limits.checkSeconds * 1000);
  h.timer.unref?.();
}

/** What the proxy asks: the state, looked at first if there has been no look yet, and refreshed in the background when the last one is old. */
export async function currentBuildStop(env: Record<string, string | undefined> = process.env): Promise<BuildStopState> {
  const h = holder();
  if (!h.state) return refreshBuildStop(env);
  if (Date.now() - h.state.checkedAt > limits.checkSeconds * 1500) void refreshBuildStop(env);
  return h.state;
}

/** For tests: forget the stored state and stop the timer. */
export function resetBuildStop(): void {
  const h = holder();
  if (h.timer) clearInterval(h.timer);
  h.state = null;
  h.running = null;
  h.timer = null;
}
