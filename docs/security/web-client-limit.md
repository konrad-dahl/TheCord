# The limit of the web client

> The web version of TheCord protects your messages from our database, backups, logs and media server. A person who controls our web server can ship altered code to the web client. TheCord has no desktop or mobile app today, so this limit applies to everyone who uses it.

That is the sentence the product shows with the update prompt (`t.buildGuard.webLimit` in `src/i18n/dictionary.ts`, in Swedish and English), and the privacy policy is to carry it at the cut-over. **The verified desktop and mobile apps do not exist yet.** The sentence says so: the web client is the only client, and the limit applies to everyone who uses it.

## The honest paragraph

The encryption runs in your browser, and your browser gets that code from TheCord's server every time you open it. So whoever controls the server, including its owner, could serve one person altered code that reads that person's messages and sends them away, and the cryptography underneath would not stop it. Nothing about how well MLS is built changes this; it is a limit of the web, which has no way yet for a browser to insist on a particular, published version of a site's code. It affects only people who load the altered code, it can be aimed at one person, and the person would not see it. Against everything else (a stolen database, a backup, a log, a seized disk, the voice server, the network) the web client holds fully. A signed app installed from a store and built so anyone can reproduce it would close the gap; **TheCord has no such app**, so the web client is the only client and this limit applies to everyone who uses it.

## What narrows it

Each measure below is in the code and checked by the tests named; none of them removes the limit.

- **A separate origin.** The chat client runs on `chat.thecord.konradsystems.se`, which loads no third-party script on any page (not Clerk's, not any other), under a policy that allows scripts only from that origin's own files, with no nonce and no inline script (`chatCsp` in `src/lib/csp.ts`). This shrinks what can read decrypted messages in the browser to TheCord's own code ([decision](../decisions/chat-origin.md)). Live today: the chat host serves the same pages as the main host while the switch is off, so the strict policy shows only once `CHAT_ORIGIN` and `E2EE_ENABLED` are set.
- **Subresource integrity.** The chat page is one fixed file whose script and stylesheet carry a sha384 `integrity` computed when the client was built, and the build manifest lists the shell and the bundle with their hashes. No script is claimed to have integrity that does not.
- **A signed manifest of the build.** Every file the browser can be sent (`/_next/static` and `public/`) is listed with its sha384, the commit and a sequence number, and the list is signed with the owner's Ed25519 key (`scripts/build-manifest.mjs`, `sign-manifest.mjs`). The server cannot make the signature; a hostile server can withhold it or serve an old pair, and cannot forge one. The signed pair is also published on the git tag `build-<sequence>`, with the public key.
- **A service worker that pins it.** The first time the browser sees a manifest whose signature verifies, `public/chat-sw.js` pins it and the key. After that it answers a script, style or wasm file only if its hash is in the pinned manifest. A newer manifest signed by the same key is offered to the person as an update they accept with a button; one that does not verify, or is older, is refused. A dropped connection, a body cut short or a page sent under another type does not get past it: what the worker cannot check, it does not load. Nothing runs on a timer.
- **A check from outside, and a stop.** A computer at GitHub fetches what the chat origin serves every five minutes and compares it with the signed build, and the server compares its own files with it every minute and stops the chat client when they differ ([the outside check](../build-verification.md#the-outside-check)). Someone with full control of the server can switch the stop off and can serve one person altered code between two looks.
- **A second party can rebuild it.** Anyone can rebuild the commit named in the manifest from nothing, in the build image pinned by digest (`NODE_IMAGE` in `Dockerfile.deploy`), and compare the hash of the manifest with the signed one (`scripts/reproduce-build.mjs`), and check the signature against the public key in this repository. [Verifying the build](verify-build.md) has the steps.

## What it does not close

- **The first visit.** The worker pins what it first sees. An operator who ships altered code on a person's first visit is not caught by it. Someone who has verified the build by hand is.
- **The worker file.** The same server serves it. A hostile server can offer another worker; the pinned worker checks the file at every navigation and refuses the page when it differs, but a visit when no tab is open and the hostile worker was fetched since the last check is a gap.
- **The worker does not yet hash the shell and the bundle.** The chat page has no inline script, so it can be pinned like any file, but the service worker pins only the files under `/_next/static` until the next step of the work.
- **Browsers without Ed25519 in Web Crypto** (before Chrome 137, Firefox 129, Safari 17) cannot verify the signature, so they pin nothing and the page says the build could not be checked.
- **The key is pinned on first sight** and never replaced; a changed key means clearing the site's data once.
- **Not yet in use**: browser-enforced integrity (the WAICT proposal, a prototype behind a setting in Firefox Nightly at the time of writing) and Meta's Code Verify extension, which covers Meta's sites only.

## What you can do

Check the build yourself ([steps](verify-build.md)), compare the key the page pinned with the one in this repository, and tell us if they differ.
