# Verifying the chat client's build

The chat client is served from its own origin (`CHAT_ORIGIN`, `chat.thecord.konradsystems.se`), which loads no third-party script. This page is for the person who runs TheCord and for anyone who wants to check what the chat origin serves. The reasons and the limits are in [the decision](decisions/chat-origin.md).

## What is published

At `/.well-known/thecord/` on the chat origin (404 while `E2EE_ENABLED` is off):

| File | What it is |
|---|---|
| `build-manifest.json` | Every file of the build the browser can be sent (`_next/static/...` and `public/`) with its sha384, the commit and a sequence number (the commit's time in seconds). Written in one canonical form, so the signed bytes are the bytes served |
| `build-manifest.sig` | The base64 Ed25519 signature of those bytes, made with the owner's key. Absent until someone has signed the build |
| `build-key` | The owner's public key, base64 of its SPKI. From `BUILD_MANIFEST_PUBLIC_KEY` when that is set, else from the folder |
| `build-log.json` | The manifest's entry in Sigstore's public Rekor log, with the proof that the log holds it (see [The public log](#the-public-log)). Absent until the build has been put in the log |

The four are read from `BUILD_MANIFEST_DIR` (default `./build-manifest` beside the server; in the image `/app/build-manifest`). The server only relays them. The signed pair and the log entry are also published to the git tag `build-<sequence>` of the repository, under `build/`; the public key is on every such tag.

## How a build gets its manifest and its signature

1. **The image build** (`Dockerfile.deploy`) runs `node scripts/build-manifest.mjs` after `next build` when it is given `SOURCE_COMMIT` and `SOURCE_SEQUENCE` as build arguments (`git rev-parse HEAD` and `git show -s --format=%ct HEAD`; the build context has no `.git`). It writes the manifest into the image, and writes `.next/server/subresource-integrity-manifest.json`, the hashes Next puts on the scripts it writes into a page (`experimental.sri` in `next.config.ts`; its own plugin only exists for webpack, and this app builds with Turbopack). Without the two arguments nothing is written and the chat origin runs unpinned.
2. **After the deploy, the owner signs what public source builds.** The workflow *Sign the build* (Actions; it runs by itself after every successful Deploy of `main`, on the address in the repository variable `SIGN_ORIGIN` or else the main origin, and by hand with an origin as input; the key is the repository secret `BUILD_MANIFEST_SIGNING_KEY`) does not sign what the origin serves because the origin serves it. Its job `rebuild`, which has no secret, takes the commit named in the served manifest, refuses it unless it is a full sha on `main` whose time is the manifest's sequence (`scripts/check-served-build.mjs commit`), rebuilds it from nothing in the Node image pinned in `Dockerfile.deploy` (`scripts/reproduce-build.mjs`, as `reproduce.yml` does, with the Clerk key from the repository variable) and fails unless the manifest it wrote is the same bytes as the served one. Its job `sign` then fetches the served manifest again, requires the same hash (`check-served-build.mjs same`), checks that every file the origin serves hashes as it says (`verify-manifest.mjs --origin ... --unsigned`), signs the manifest it rebuilt, records it in Rekor's public log (`scripts/log-manifest.mjs`; next section) and tags it, then hands the log entry and the signature to the server: the repository secret `SIGN_PLACE_KEY` may run one command there, `thecord-manifest-sig`, which reads the signature on stdin and puts it beside the served manifest only when it verifies against that manifest with the owner's public key, and in its `log` form reads the log entry on stdin and puts it there only when the entry holds that manifest signed by the owner's key and its proof checks against Rekor's key (the entry goes first, so a browser never sees a signature without its proof). The job ends by checking the origin's signature and log entry against the key it signed with. An origin that serves other code than the commit builds (altered files with a manifest written to match, a manifest naming a commit that is not on `main`, a preview, which runs a development build) gets no signature, whoever starts the workflow and whatever address they give it. The same steps by hand, on the owner's machine:

   ```
   curl -o served.json https://chat.thecord.konradsystems.se/.well-known/thecord/build-manifest.json
   node scripts/reproduce-build.mjs --commit <the commit in served.json> --clerk-key <key> --against served.json   # must end in MATCH
   node scripts/verify-manifest.mjs --origin https://chat.thecord.konradsystems.se --unsigned
   node scripts/sign-manifest.mjs --manifest served.json --key ~/keys/thecord-owner.pem
   ```

   `sign-manifest.mjs` writes `build-manifest.sig`, `build-key` and `build-manifest.dsse.json` (the same manifest as a signed envelope, for the log) beside it. Then `node scripts/log-manifest.mjs --manifest served.json` puts the envelope in Rekor and writes `build-log.json`.

   **What the server needs once:** the command behind `SIGN_PLACE_KEY` has to answer `log` as well as `sign`, as described above. It lives on the server and not in this repository; until it does, the workflow stops at the hand-over of the log entry and no signature is published.

   What the workflow cannot enforce from inside the repository, and the owner sets on GitHub: the secret `BUILD_MANIFEST_SIGNING_KEY` belongs in an environment named `signing` whose deployment branches are `main` only (the `sign` job names it), and `main` must be protected so that a token on the server cannot push to it or edit the workflow there. A token with admin rights over the repository can change those settings; the check that holds without them is the rebuild, and a signature the token's holder obtains that way is for source that is public in `main`.

3. **The signature is put where the server reads it**: `build-manifest.sig` and `build-key` into `BUILD_MANIFEST_DIR` next to `build-manifest.json` (the same bytes: the signature covers them exactly), or `BUILD_MANIFEST_PUBLIC_KEY` set in the environment for the key. The server cannot make a signature, so a hostile server can withhold it or serve an old pair, and cannot forge one. An old pair has a lower sequence than the one a browser pinned and is refused.

### The key

Made once, on a machine that is not the server, and never inside this repository (the script refuses a path in it):

```
node scripts/manifest-keygen.mjs ~/keys/thecord-owner.pem
```

It writes the private key (mode 0600) and prints the public key. Put the private key's PEM text in the repository secret `BUILD_MANIFEST_SIGNING_KEY` if the workflow signs, and nowhere else; publish the public key in the README and with each release, so a verifier has a key that does not come from the server. Nothing here rotates a key: a browser pins the first key it saw. To change it, publish the new key, and have people clear TheCord's site data (the worker, its caches) once.

## The public log

A signature says the owner signed a build. It does not say the owner signed the same build for everyone: a server that holds a signed build can show it to one person and another signed build to the rest, and nobody would see the difference. So every signed build is also recorded in [Sigstore's Rekor](https://docs.sigstore.dev/logging/overview/), a public append-only log (an entry cannot be changed or removed, and anyone can read the log and watch for an entry they do not recognise). A build that is not in it is refused.

- **What goes in.** `sign-manifest.mjs` writes the manifest as a [DSSE](https://github.com/secure-systems-lab/dsse) envelope signed by the owner's key, and `log-manifest.mjs` puts it in Rekor as a `dsse` entry. That entry type holds an Ed25519 signature, and its payload hash is the sha256 of the manifest's bytes, so the entry of a manifest you hold is found with `rekor-cli search --sha sha256:<the manifest's sha256>` (checked against Rekor's staging instance; searching by the owner's key found nothing there, so a list of every build the key ever signed is read from the log itself, with Sigstore's `rekor-monitor`, and not by key). (Rekor's `hashedrekord` type cannot hold a pure Ed25519 signature, and its `rekord` type is not accepted for submission.) The script checks the inclusion proof Rekor answers with, exactly as the browser will, before it writes `build-log.json`; it holds no secret and sends nothing that is not public.
- **What the browser checks.** Before the worker pins a build, and again before it moves the pin to a newer one (when the page is told, and when the person presses the button), it reads `build-log.json` and requires that: the entry is a `dsse` entry whose payload is this manifest (its sha256) and which carries a signature by the build's own key over it, which the worker verifies itself; the leaf hash of the entry is in the log's Merkle tree by the inclusion proof (RFC 6962); and the tree's root and size are in a checkpoint that Rekor's own key signed (ECDSA P-256; the key is a constant in `public/chat-sw.js`, so it is covered by the manifest's hash like the rest of the worker). The worker does not ask Rekor anything: the server relays the proof, and cannot forge one.
- **What it refuses.** A build that is signed and has no entry, or whose entry is for another manifest or another key, or whose proof does not reach a root Rekor signed, is *refused*: on a first visit nothing is pinned and the page is the worker's own refusal page, no file of it is answered; against an existing pin the pin stays and the newer build is not offered. (An unsigned build is as before: nothing is pinned and the page says the signature could not be checked.) A pin made before this was required has no entry and stays a pin; the next build it is offered must be in the log.
- **Preview.** `node scripts/preview-build-log.mjs` runs the real worker against a local origin that publishes a signed build, with a log in memory and a key of its own, and prints what it does: a signed and logged build is pinned, a signed build that is not in the log is refused (the page and its script answered 503), an entry for another build is refused, a newer build that is signed and not logged leaves the pin where it was, and one that is logged is offered as an update. `src/__tests__/build-log.test.ts` and `chat-sw.test.ts` run the same rules, and check the worker's code against an entry the real Rekor holds (`src/__tests__/fixtures/rekor-entry.json`).
- **The limits.** Rekor proves that an entry exists and that it was not changed; it does not prove that a browser was served the build the log lists. What it adds is that a build the browsers accept is in a log anyone can read, so a build served to one person must appear where everyone can see it. The worker accepts Rekor's current key only; if Sigstore rotates it, the worker file changes with the new key and is signed like any other build, and a browser that pinned the old build moves to it by the usual update step (the old key still checks the old build's entry). The checkpoint's origin names a shard (`rekor.sigstore.dev - <tree id>`), and every shard is signed by the same key, so a new shard needs nothing here. A person who wants to be sure no build they were not shown is signed with the owner's key reads the log's new entries (`rekor-monitor` does that and filters by the verifier key); this repository does not run a monitor.

## Checking a build yourself

Take the public key from the repository (not from the origin), and:

```
node scripts/verify-manifest.mjs --origin https://chat.thecord.konradsystems.se --key <public key>
```

The signature verifies against your key, the manifest's entry is in Rekor's public log with an inclusion proof that checks against Rekor's key (a build with no entry fails: `NOT IN THE PUBLIC LOG`), and every file the origin serves hashes as the manifest says. Or against a tag you cloned:

```
git checkout build-<sequence>
node scripts/verify-manifest.mjs --manifest build/build-manifest.json --sig build/build-manifest.sig --log build/build-log.json --key <public key> --dist .next --public public
```

with `.next` from your own build of the commit in the manifest. Rebuilding the commit from nothing, in the pinned image, and comparing the hash of the manifest with the signed one is its own page: [verify-build.md](verify-build.md). The Node image is pinned by digest in `Dockerfile.deploy` (`NODE_IMAGE`), the build is named after its commit, and two builds of one commit give the same manifest.

## What the browser does

`public/chat-sw.js` (registered by `BuildGuard` on the chat origin only):

- **First visit**: fetches the manifest, signature, key and log entry, and if the signature verifies (Web Crypto Ed25519: Chrome 137, Firefox 129, Safari 17) and the build is in the public log (above) pins the manifest, the key and the entry. If the signature does not verify it pins nothing, the chat runs as it would without the worker, and the page says the signature could not be checked. If the signature verifies and the build is not in the log it pins nothing and refuses the build.
- **Every script, style and wasm file under `/_next/static` and `/chat-app/`** (the chat client's bundle, built into `public/chat-app`) is hashed as it arrives and answered only when it is in the pinned manifest; a file that is not, or differs, gets a 503.
- **Every navigation** fetches the published manifest. The same one: nothing happens. A newer one signed by the pinned key *and in the public log*: the worker answers the navigation with its own page (a form, no script) asking the person to update, and the new files stay refused until they press the button, which moves the pin and goes back to the page they asked for. One that does not verify, is not in the log, is older, or whose worker file differs from the one it names: refused, with a page that says nothing of it was loaded. An open page is told by message and shows the same prompt.
- **Every page the chat origin answers** (a navigation whose response is `text/html`) is read in full, hashed with sha384 and compared with the manifest's `chat-shell.html` entry, the one fixed HTML shell of the chat client. The bytes that were hashed are the bytes the page gets; the worker does not fetch the page a second time for the browser. A page with one more inline script, another page the server writes (an error page included), or a manifest with no `chat-shell.html` entry is answered with the worker's own refusal page (status 503, no script) and none of it is loaded. Before it refuses, the worker fetches the page once more with `cache: "no-store"` (also when the first body was already consumed), so a stale copy in the browser's HTTP cache is not taken for the server's page. The shell is compared with the pinned manifest only: a newer build's shell is not accepted until the person has accepted that build's manifest. Redirects, JSON and other responses that are not HTML pass as they came, and `/chat-start`, `/chat-enter` and `/chat-session` (a ticket that works once) are not fetched by the worker at all.
- **On the chat pages** (`BuildInfo`, over the header): a panel "Signed build <sequence>, commit <short sha>" that opens to the sequence, the full commit, the fingerprint of the key the build was checked against (`sha384-` and the base64 of the SHA-384 of the key text, the form the README prints under the key), links to the README's copy of the key and to this page, and a button. The button compares the key the browser pinned with the key printed in the README as it was when this build was made and shows an alert when they differ. That copy ships inside the pinned bundle, so it is a convenience and not the check: the person compares the fingerprint, or the key, with the README on GitHub, which the server does not control, or runs `verify-manifest.mjs` with that key as above. A browser that pinned nothing shows no panel. Both languages.
- Nothing runs on a timer.

## Members checking each other's build

The signature above protects a person from the server. It says nothing of the other people in a group: a client that was patched, or runs a build another key signed, is invisible to them. So the clients check each other, with no action from anyone (`src/lib/e2ee/builds.ts`).

- **What is sent.** The worker tells the page which build it pinned: the manifest's sequence, the sha384 of the manifest's bytes and the sha384 of the key text that signed it. The page puts these into a `build` application message of each server's MLS group, signed with the person's identity key like every other group message, when its device joins the group, when it is added, and whenever the worker pins a different build (after an accepted update). The server stores ciphertext and learns none of it. A client with no pin (the browser could not check the signature, or the worker has not pinned yet) sends nothing and compares nothing.
- **What is compared.** Whoever opens the group's messages (the channel reader) keeps each person's newest report, taken by the sender's own time so a report replayed into the group by another member does not move it; a report counts only when its signature checks against the sender's identity key. Against this client's own pin, a member is:
  - `key`: reporting a build signed by another key. Shown as an alert, whatever the sequence.
  - `unknown`: the same key and sequence but another manifest hash. Shown as an alert.
  - `behind`: the same key and a lower sequence. Shown as a note: it may only be out of date.
  - nothing, for the same build, for a newer build under the same key (the client's own update prompt covers that), and for a member who has sent no report.
- **Where it shows.** A banner over the messages of an encrypted server, naming the members (or their count when there are more than three), in English and Swedish.
- **The limit.** A client that is rigged can report whatever it likes about itself, so this does not prove another person's client is honest. It catches a client that is honestly on another build or key, and any client whose reported build is not the one the honest member pinned; it is one more signal beside the signed manifest, not a replacement for it.

## Turning the chat origin on (and the first thing to check)

Set `E2EE_ENABLED=true`, `CHAT_ORIGIN=https://chat.thecord.konradsystems.se` and list both origins in `AUTH_ALLOWED_ORIGINS` (the server refuses to start otherwise). Then, once, with a real sign-in:

1. Sign in on the main origin, open `https://chat.thecord.konradsystems.se/servers`. You should land in the chat with no loop. The browser goes `/servers` (chat) to `/chat-start`, to `/chat-enter` (main), to `/chat-session?ticket=…` (chat) and back to `/servers`, and the chat host then holds a `thecord_chat` cookie. How the session crosses is in `docs/decisions/chat-origin.md`; it does not depend on how Clerk scopes its cookies, and `TWO_FACTOR_KEY` and `CLERK_SECRET_KEY` must be set. A 503 `session_unchecked` from `/chat-session` means Clerk's Backend API did not answer; a 403 `ticket_not_for_this_browser` means the browser lost its `thecord_enter` cookie on the way. Turn `CHAT_ORIGIN` off if it does not work. Also list the chat origin in `WEBAUTHN_ORIGINS`, so a passkey can be used there.
2. In the browser's network panel, no request goes to Clerk's hosts from the chat origin, and the page's `Content-Security-Policy` has none.
3. `node scripts/verify-manifest.mjs --origin ... --key ...` ends with the three "verifies / matches / serves" lines.
