# Rebuilding TheCord's published build yourself

The owner signs a manifest of the chat client's files ([build-verification.md](build-verification.md)). A signature says the owner saw those files being served; it does not say they come from the source in this repository. This page is for a second party who wants to check that: rebuild one commit from nothing, on your own machine, and compare the hash of the manifest you get with the one that was signed. If the two are the same, the files served are the files this commit builds, byte for byte.

You need a machine with Docker (or Node 22 and pnpm 10 if you accept a weaker pin, see below), `git`, and about 3 GB of memory and 5 minutes. You do not need an account, a key of ours or any secret.

## What goes into a build

A rebuild is only the same build when the inputs are the same. There are four, and nothing else:

| Input | Where it comes from |
|---|---|
| The commit's files | the commit sha you name; the build is cloned from it, so a dirty checkout cannot leak in |
| The commit's time in seconds | `git show -s --format=%ct <commit>`; it is the manifest's `sequence` |
| The public Clerk key the site was built with (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`) | public: it is in the main site's page, see below |
| The Node image, by digest, and the lockfile | `Dockerfile.deploy` (`NODE_IMAGE`) and `pnpm-lock.yaml`, installed with `--frozen-lockfile` |

`next.config.ts` names the build after the commit and derives the key Next salts its server action names with from the commit as well; both were random before, which made two builds of one commit differ in a file name and in one script. The environment of your machine, your paths and the time of day are not inputs: `scripts/reproduce-build.mjs` starts the build with an empty environment but these values, and two rebuilds in different folders produced the same hash (below).

## Rebuild

1. **Find the commit and the key to compare with.** The signed manifests are on the git tags `build-<sequence>` of the repository, in `build/`, one for every build that has been served (`signed-<sequence>` holds the same and is pushed before the deploy). Pick one:

   ```
   git clone https://github.com/konrad-dahl/TheCord.git && cd TheCord
   git tag --list 'build-*'
   git show build-<sequence>:build/build-manifest.json | head -5   # "commit" is the sha to rebuild
   ```

   The owner's public key is in the README and on every such tag (`build/build-key`); take it from the repository, not from the website.

2. **Get the Clerk publishable key.** It is public and is in the page of the main site, which loads Clerk:

   ```
   curl -s https://thecord.konradsystems.se/ | grep -o 'pk_live_[A-Za-z0-9=_-]*' | head -1
   ```

   If it is not the key the signed build used, the files that hold it will differ and the check below names them.

3. **Rebuild in the pinned image.** From the checkout of step 1, with `<sha>` the commit and `<key>` the key from step 2:

   ```
   IMAGE=$(sed -n 's/^ARG NODE_IMAGE=//p' Dockerfile.deploy)     # node:22-slim@sha256:...
   docker run --rm -v "$PWD":/repo:ro -v "$PWD/rebuild":/rebuild "$IMAGE" sh -c '
     apt-get update -qq && apt-get install -y -qq git openssl ca-certificates &&
     corepack enable && corepack prepare pnpm@10 --activate &&
     git config --global --add safe.directory /repo &&
     node /repo/scripts/reproduce-build.mjs --commit <sha> --clerk-key <key> --repo /repo --work /rebuild/work \
       --against /repo/build/build-manifest.json'
   ```

   after `git checkout build-<sequence>` so that `build/build-manifest.json` is the signed one. The script clones the commit into `rebuild/work/src`, runs `pnpm install --frozen-lockfile`, the chat client build (`scripts/build-chat-client.mjs`), `prisma generate` and `next build`, writes the manifest with `scripts/build-manifest.mjs`, prints its hash, and compares it with the manifest given to `--against` (a file, or the address `https://chat.thecord.konradsystems.se/.well-known/thecord/build-manifest.json`). It ends in one of:

   ```
   manifest sha256: 5f1c...
   published manifest sha256: 5f1c...
   MATCH: your build is the published build, byte for byte
   ```

   or `NO MATCH`, with the files that differ, the files only one side has, and whether the commit differs. Exit status 0 is a match, 1 a difference, 2 a refused start.

   Without Docker, on a machine with Node 22 and pnpm 10, run the same script directly: `node scripts/reproduce-build.mjs --commit <sha> --clerk-key <key> --against build/build-manifest.json`. It builds the same way, but Node's patch version and the operating system are then yours, not the pinned image's; a mismatch there is possible and is reported as one.

4. **Check the signature** on the manifest you compared with, against the key from the repository:

   ```
   node scripts/verify-manifest.mjs --manifest build/build-manifest.json --sig build/build-manifest.sig --log build/build-log.json --key <the owner's public key>
   ```

   A match in step 3 and a verifying signature here say: the owner signed exactly what this commit builds. The `--log` entry says it is also in Sigstore's public Rekor log, so it is a build everyone can see ([the public log](build-verification.md#the-public-log)).

5. **Sign what you rebuilt, with your own key** (optional; it is what makes you a second party on the record). Make a key away from the repository (`node scripts/manifest-keygen.mjs ~/keys/me.pem`), add `--sign-key ~/keys/me.pem` to step 3, and publish `rebuild/work/out/build-manifest.sig` and `build-key` where people can find them (an issue or a pull request on the repository is enough, with the manifest hash and the commit). Anyone checks your attestation with `verify-manifest.mjs --manifest ... --sig ... --key <your public key>`. It is a signature over the same bytes as the owner's: two keys, one hash.

The check is also run on every push to main by the workflow *Reproduce the build* (`.github/workflows/reproduce.yml`): two jobs on separate machines, each in the pinned image, and a third that fails unless the two manifests are the same bytes.

## A run

Run on 2026-12-16 for commit `8b2bbdb133832d557a34bd7cc388a72e9fec8091` (sequence `1797384203`, Node v22.23.5, 64 files, with a stand-in Clerk key, on the host's Node rather than in the pinned image, and with the dependencies copied from one `node_modules` (`--modules-from`) instead of installed by `pnpm install`, because the machine had no Docker and may not install packages; the Docker command in step 3 and the first run on real inputs are for the owner or the first second party to do). Two runs of `scripts/reproduce-build.mjs`, the first in `/tmp/verify-a` and the second, from another working folder, in `/tmp/other/verify-b`, each cloning the commit and building it:

```
verify-a   manifest sha256: fb19ee16a91eddc04ba46f5e1914492cdc58cc85ae97188685b01dc88b5e2f2d
verify-b   manifest sha256: fb19ee16a91eddc04ba46f5e1914492cdc58cc85ae97188685b01dc88b5e2f2d
           published manifest sha256: fb19ee16a91eddc04ba46f5e1914492cdc58cc85ae97188685b01dc88b5e2f2d
           MATCH: your build is the published build, byte for byte
```

The second run signed its manifest with a key of its own, and `verify-manifest.mjs` verified that signature. Before the build was named after its commit and its action key was fixed, the same two builds differed in the build's name (every file under `_next/static/<name>/`) and in one script (`invalidateCacheAction`'s id), which is what those two changes remove.

## What this proves, and what it does not

- It proves the files in a signed manifest are what the commit builds, on the inputs above. A server that serves other files is found by `verify-manifest.mjs --origin ...`, and by the service worker on a visit after the first.
- It does not prove the source is free of bugs or of something hostile; the source is public so that it can be read, and that is a separate job.
- It does not stop a server that ships altered code to a person's first visit ([the decision](decisions/chat-origin.md)).
- The pin is the Node image's digest, not the packages the image installs when it starts (`apt-get install openssl ca-certificates git` is not versioned). They do not write a byte of the build's files. Lockfile packages are fixed by `pnpm-lock.yaml` and its hashes.
- The image's digest is raised on purpose when the base image is updated, in a commit of its own; builds of earlier commits are rebuilt with the digest in *their* `Dockerfile.deploy`, which is why step 3 reads it from the checkout.
- Only the files in the manifest are compared (`_next/static` and `public/`), which are every file a browser is sent. The server's own bundle (`.next/standalone`) is built the same way and is not hashed.
