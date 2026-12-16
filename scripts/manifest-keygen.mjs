#!/usr/bin/env node
// Makes the owner's signing key, once, on a machine that is not the server:
//   node scripts/manifest-keygen.mjs <path for the private key, outside this repository>
// The private key (PEM) is written there with mode 0600 and is never printed. The public key is printed in the form the
// published build-key file and BUILD_MANIFEST_PUBLIC_KEY take. A path inside this repository is refused.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateKeyPair } from "./lib/manifest.mjs";

const target = process.argv[2];
if (!target) throw new Error("Usage: manifest-keygen.mjs <path for the private key>");
const full = path.resolve(target);
let root = "";
try {
  root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {
  // not in a repository: nothing to keep it out of
}
if (root && (full === root || full.startsWith(root + path.sep))) throw new Error(`${full} is inside the repository ${root}: the private key stays out of it`);
if (existsSync(full)) throw new Error(`${full} exists: it is not overwritten`);
const { privateKeyPem, publicKeyBase64 } = generateKeyPair();
writeFileSync(full, privateKeyPem, { mode: 0o600 });
console.log(`private key written to ${full}`);
console.log(`public key: ${publicKeyBase64}`);
