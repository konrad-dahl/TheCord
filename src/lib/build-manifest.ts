import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { e2eeEnabled } from "./e2ee-server/flag";

/**
 * Where the build manifest, its signature, the public key and the proof that the build is in Rekor's public log are published from: the folder BUILD_MANIFEST_DIR names, or
 * `build-manifest` next to the server (the image build writes the manifest there; the signature is made off the server, by the
 * owner's key, and put beside it. See docs/build-verification.md). The server only relays the four files: it cannot make a
 * signature or a log entry, and the service worker checks the signature against the key it pinned and the entry against Rekor's.
 */
const FILES = {
  "build-manifest.json": { type: "application/json; charset=utf-8" },
  "build-manifest.sig": { type: "text/plain; charset=utf-8" },
  "build-key": { type: "text/plain; charset=utf-8" },
  // The entry Rekor holds for the signed manifest, with its inclusion proof: the worker checks it against Rekor's key
  "build-log.json": { type: "application/json; charset=utf-8" },
} as const;

export type PublishedFile = keyof typeof FILES;

export function manifestDir(env: Record<string, string | undefined> = process.env): string {
  return env.BUILD_MANIFEST_DIR?.trim() || path.join(/* turbopackIgnore: true */ process.cwd(), "build-manifest");
}

/** The file as an answer, or 404 while the switch is off or the file is not there (an unsigned build has no .sig). */
export async function publishedFile(name: PublishedFile, env: Record<string, string | undefined> = process.env): Promise<NextResponse> {
  const missing = NextResponse.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!e2eeEnabled(env)) return missing;
  let body: string;
  // The public key can come from the environment, so a deploy can set it without a file
  if (name === "build-key" && env.BUILD_MANIFEST_PUBLIC_KEY?.trim()) body = env.BUILD_MANIFEST_PUBLIC_KEY.trim() + "\n";
  else {
    try {
      body = await readFile(/* turbopackIgnore: true */ path.join(manifestDir(env), name), "utf8");
    } catch {
      return missing;
    }
  }
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": FILES[name].type,
      // Whoever checks the build asks for the current one: never kept by a cache
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
