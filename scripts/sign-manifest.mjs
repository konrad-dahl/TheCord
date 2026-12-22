#!/usr/bin/env node
// Signs a build manifest with the owner's key (Ed25519), writing the signature and the public key beside it:
//   node scripts/sign-manifest.mjs --manifest build-manifest/build-manifest.json --key <private key file> [--out build-manifest]
// It also writes the manifest as a signed DSSE envelope (build-manifest.dsse.json), which scripts/log-manifest.mjs puts in Rekor's
// public log. In CI the key arrives as the secret BUILD_MANIFEST_SIGNING_KEY (the PEM text) and --key is left out. The key is read and used
// and never written anywhere.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ENVELOPE_FILE, dsseEnvelope } from "./lib/rekor.mjs";
import { KEY_FILE, SIGNATURE_FILE, publicKeyBase64, signManifest, verifyManifest } from "./lib/manifest.mjs";

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const manifestPath = path.resolve(option("manifest", "build-manifest/build-manifest.json"));
const keyFile = option("key");
const pem = keyFile ? readFileSync(keyFile, "utf8") : process.env.BUILD_MANIFEST_SIGNING_KEY;
if (!pem) throw new Error("No key: pass --key <file> or set BUILD_MANIFEST_SIGNING_KEY");
const outDir = path.resolve(option("out", path.dirname(manifestPath)));

const text = readFileSync(manifestPath, "utf8");
const signature = signManifest(text, pem);
const publicKey = publicKeyBase64(pem);
// A signature that does not verify against the key it came from is a bug; say so before anything is published
if (!verifyManifest(text, signature, publicKey)) throw new Error("The signature does not verify");
writeFileSync(path.join(outDir, SIGNATURE_FILE), signature + "\n");
writeFileSync(path.join(outDir, KEY_FILE), publicKey + "\n");
writeFileSync(path.join(outDir, ENVELOPE_FILE), dsseEnvelope(text, pem) + "\n");
console.log(`signed ${manifestPath}; public key ${publicKey}`);
