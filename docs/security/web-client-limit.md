# The limit of the web client

> The web version of TheCord protects your messages from our database, backups, logs and media server. A person who controls our web server can ship altered code to the web client. TheCord has no desktop or mobile app today, so this limit applies to everyone who uses it.

That is the sentence the product shows with the update prompt (`t.buildGuard.webLimit` in `src/i18n/dictionary.ts`, in Swedish and English); the privacy policy of the encrypted service says the same in its own words (`src/i18n/legal-e2ee/`). **The verified desktop and mobile apps do not exist yet.** The sentence says so: the web client is the only client, and the limit applies to everyone who uses it.

This page is about changed code. It is the widest way in for whoever controls the server and not the only one: [what a hostile server can still do](threat-model.md#what-a-hostile-server-can-still-do-with-the-published-code) lists what is left with the published code. Until December 2026 there were two wider ones. A server could name a member of its own making, and an owner's device let it into the group without asking; now [a person decides](design.md#who-is-let-into-a-servers-group), for one identity at a time. And the chat client chose between encrypted and readable by a field in the server's answer, so an answer could turn the encryption off with no file changed and nobody told. It now always encrypts, and stops when the server says otherwise.

## The honest paragraph

The encryption runs in your browser, and your browser gets that code from TheCord's server every time you open it. So whoever controls the server, including its owner, could serve one person altered code that reads that person's messages and sends them away, and the cryptography underneath would not stop it. Nothing about how well MLS is built changes this; it is a limit of the web, which has no way yet for a browser to insist on a particular, published version of a site's code. It affects only people who load the altered code, it can be aimed at one person, and the person would not see it. Against everyone who only reads (a stolen database, a backup, a log, a seized disk, the voice server, the network) the web client holds fully for messages and files. Calls are not end-to-end encrypted yet, so the voice server can hear them. A signed app installed from a store and built so anyone can reproduce it would close the gap; **TheCord has no such app**, so the web client is the only client and this limit applies to everyone who uses it.

## What narrows it

None of these removes the limit. How each one works is on the linked page.

- **A separate origin** with no third-party script and a strict policy, which shrinks what can read decrypted messages in the browser to TheCord's own code ([decision](../decisions/chat-origin.md)). It takes effect once `CHAT_ORIGIN` and `E2EE_ENABLED` are set.
- **Subresource integrity** on the script and stylesheet of the one fixed chat page.
- **A signed manifest of the build**, with the owner's key, which the server does not hold, and an entry in a public log ([what is published](../build-verification.md#what-is-published)).
- **A service worker that pins it**, and answers only the files of the pinned build until the person accepts a newer one ([what the browser does](../build-verification.md#what-the-browser-does)).
- **A check from outside, and a stop** ([the outside check](../build-verification.md#the-outside-check), [the server's own stop](../build-verification.md#the-servers-own-stop)). Someone with full control of the server can switch the stop off and can serve one person altered code between two looks.
- **A second party can rebuild it** from the source and compare ([verifying the build](verify-build.md)).

## What it does not close

- **The first visit.** The worker pins what it first sees. An operator who ships altered code on a person's first visit is not caught by it. Someone who has verified the build by hand is.
- **The server can have the pin cleared.** A response with the `Clear-Site-Data` header, set to `"storage"`, makes the browser delete the pin and the verified files and remove the worker. The browser does this before the worker is handed the response, so the worker cannot keep them, and writing the pin back would not bring the worker back. It also happens for responses the worker never sees: an answer from the API, or a picture that another site loads from the chat's address. After that the next visit is a first visit and the build is not checked. A worker file the server swaps can also delete the pin, as it installs, while the pinned worker is still the one answering. While the pinned worker is still running, it refuses with its own page any answer it fetched itself that carries the header, loads nothing more once it finds its pin gone, and pins nothing in its place. That warns the person who is there to see it; it does not protect the next visit. Tried in a Firefox-based browser (version 135), where leaving cookies out of the request made no difference.
- **The worker file.** The same server serves it. A hostile server can offer another worker; the pinned worker checks the file at every navigation and refuses the page when it differs, but a visit when no tab is open and the hostile worker was fetched since the last check is a gap.
- **Browsers without Ed25519 in Web Crypto** (before Chrome 137, Firefox 129, Safari 17) cannot verify the signature, so they pin nothing and the page says the build could not be checked.
- **The key is pinned on first sight** and never replaced; a changed key means clearing the site's data once.
- **Not yet in use**: browser-enforced integrity (the WAICT proposal, a prototype behind a setting in Firefox Nightly at the time of writing) and Meta's Code Verify extension, which covers Meta's sites only.

## What you can do

Check the build yourself ([steps](verify-build.md)), compare the key the page pinned with the one in this repository, and tell us if they differ.
