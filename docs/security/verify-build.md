# Verifying the build

Anyone can check that the code the chat origin serves is the code in this repository, and that the owner signed it. This page is the short path; the full operating procedure (how the owner signs a build, the key, what the service worker does) is in [docs/build-verification.md](../build-verification.md), and the reasons and limits in [the chat origin decision](../decisions/chat-origin.md) and [the web client's limit](web-client-limit.md).

You need Node.js 22, pnpm 10 and a clone of this repository. The published files appear on the chat origin only while `E2EE_ENABLED` is on (they answer 404 while it is off); in production it is on.

## 1. Get the public key from the repository, not from the server

The owner publishes the public key in this repository (the README, and on every `build-<sequence>` tag), not only on the server. A server that served a forged key would otherwise sign its own lies, so copy the key from the repository. The README prints the key and its fingerprint, and the workflow `.github/workflows/manifest.yml` signs every deploy and records the signed manifest in Sigstore's public Rekor log ([docs/build-verification.md](../build-verification.md)).

## 2. Check what the origin serves

```
node scripts/verify-manifest.mjs --origin https://chat.thecord.konradsystems.se --key <public key>
```

It fetches `/.well-known/thecord/build-manifest.json`, its signature and the key the origin publishes, stops if that key is not the one you passed, checks the signature against **your** key, and then fetches every file the manifest lists from the origin and hashes it. It prints `signature verifies` and then `the origin serves the manifest's files`, or names the files that differ. A bad signature ends with `SIGNATURE DOES NOT VERIFY`.

## 3. Rebuild the commit and compare

The manifest names the commit it was built from. Build that commit from nothing and compare the hash of your manifest with the signed one (the linked page runs it in the pinned Docker image, the strongest form; this is the short form on your own Node):

```
git clone https://github.com/konrad-dahl/TheCord.git && cd TheCord
node scripts/reproduce-build.mjs --commit <commit> --clerk-key <the public Clerk key> --against build/build-manifest.json
```

The commit's files, its time, the public Clerk key and the Node image (pinned by digest in `Dockerfile.deploy`) are the whole input of a build, so your build gives the same files and the same manifest hash as the owner's. A difference is a reason to ask, and the command names the file that differs. The steps, the inputs and what the check cannot prove are in [rebuilding the published build](../verify-build.md); GitHub also rebuilds every commit twice on separate machines and fails unless the two manifests match (`.github/workflows/reproduce.yml`).

## 4. Check what your browser pinned

The service worker pins the manifest and key it first saw. Open the chat origin's developer tools, Application, Service Workers, and compare the key the worker holds with the one in the repository. If the page shows that a build was refused, nothing of the changed files was loaded.

## 5. Check the headers

Open a chat page on the chat origin while signed in and read the response headers of the page in the browser's network panel. (A signed-out visit is sent to the main origin to sign in, so a plain `curl` of a chat address shows a redirect, not the page.) The `content-security-policy` must have `default-src 'self'`, a `script-src` of `'self'` and `'wasm-unsafe-eval'` with no host and no nonce, `connect-src` of `'self'` and the voice server only, `frame-src 'none'`, `frame-ancestors 'none'`, and `cross-origin-opener-policy: same-origin`. No Clerk host appears in it. (An instance with the switch off answers on the chat host with the main origin's policy, which does include Clerk's hosts.)

## What this proves, and what it does not

It proves the files you were served are the ones in the signed manifest and, if you rebuild, that they come from the named commit. It does not prove the first thing your browser ever saw was honest unless you ran step 3 yourself, and it does not cover a browser that cannot verify Ed25519. See [the limit of the web client](web-client-limit.md).
