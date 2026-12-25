import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { README_BUILD_KEY } from "./build-key";
import { manifestDir } from "./build-manifest";
import { currentBuildStop, type BuildStopState } from "./build-stop";
import { chatSplit } from "./chat-origin";

/** The address the chat's code comes from when no CHAT_ORIGIN is set (a development copy has none). */
const DEFAULT_CHAT_ORIGIN = "https://chat.thecord.konradsystems.se";

export interface CodeCheckFacts {
  address: string;
  commit: string | null;
  sequence: number | null;
  /** The commit's time, from the sequence (the manifest's sequence is the commit's time in seconds). */
  builtAt: string | null;
  buildFingerprint: string | null;
  keyFingerprint: string;
  look: "ok" | "pending" | "stopped" | "off" | "unknown";
}

/** The fingerprint the strip in the chat shows for a key: sha384- and the base64 of the SHA-384 of the key text. */
export function keyFingerprint(key: string): string {
  return "sha384-" + createHash("sha384").update(key).digest("base64");
}

/** What the page says about the build this server was made from. All of it is the server's own word; the page says so. */
export async function readCodeCheckFacts(env: Record<string, string | undefined> = process.env, state?: BuildStopState): Promise<CodeCheckFacts> {
  const address = chatSplit(env)?.chat ?? DEFAULT_CHAT_ORIGIN;
  let commit: string | null = null;
  let sequence: number | null = null;
  let buildFingerprint: string | null = null;
  try {
    const text = await readFile(/* turbopackIgnore: true */ path.join(manifestDir(env), "build-manifest.json"), "utf8");
    const manifest = JSON.parse(text) as { commit?: unknown; sequence?: unknown };
    commit = typeof manifest.commit === "string" && /^[0-9a-f]{40}$/.test(manifest.commit) ? manifest.commit : null;
    sequence = Number.isFinite(Number(manifest.sequence)) ? Number(manifest.sequence) : null;
    buildFingerprint = createHash("sha256").update(text, "utf8").digest("hex");
  } catch {
    // no manifest: the page says there is no signed build to show
  }
  const look = (state ?? (await currentBuildStop(env))).status;
  return {
    address,
    commit,
    sequence,
    builtAt: sequence === null ? null : new Date(sequence * 1000).toISOString().replace(/\.\d+Z$/, "Z"),
    buildFingerprint,
    keyFingerprint: keyFingerprint(env.BUILD_MANIFEST_PUBLIC_KEY?.trim() || README_BUILD_KEY),
    look,
  };
}
