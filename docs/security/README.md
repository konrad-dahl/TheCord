# Security and encryption

TheCord is built so that the people in a group are the only ones who can read what the group says or shares, and so that the person who runs the server is not an exception. These pages say how that works, what it protects against, what it cannot, and what the server still sees. They are written for anyone who wants to check the claims, not only for programmers, and every claim names the file in this repository that makes it true.

| Page | What it answers |
|---|---|
| [Design](design.md) | How messages, files and voice are protected: MLS per group of readers, devices, the identity key, the recovery key |
| [Threat model](threat-model.md) | Who might attack, what each one gets, and what nobody can promise |
| [What the server still sees](server-visible-data.md) | The exact list of what is not hidden: who is in which group, when, how big, from which address |
| [The limit of the web client](web-client-limit.md) | Why a web page is weaker than an installed app, in one honest paragraph, and what narrows the gap |
| [The cut-over of a server](legacy-purge.md) | The switch, the freeze of the old messages, the purge and its 14-day window, the sealed names, and the production run |
| [Lost keys mean lost history](lost-keys.md) | The decision that nobody, the owner included, can restore what a person loses with every device and the recovery key |
| [Verifying the build](verify-build.md) | Steps to check that the code the chat origin serves is the code in this repository |

## What is in the code today, and what is still to come

TheCord's end-to-end encryption went on as one cut-over. Its switch (`E2EE_ENABLED`, read in `src/lib/e2ee-server/flag.ts`) is on in production: messages, files and the sound of calls are sent as ciphertext, and the plaintext routes refuse anything new with a 409. The deletion of what was stored readable before the switch is not finished; the table says how far each part has come.

These pages describe the design as it runs where it is built and mark what is not. This table is the short version, and it is kept in step with the code:

| Part | State |
|---|---|
| MLS (RFC 9420) in the browser: OpenMLS compiled to WebAssembly, run in a worker, state sealed on the device | Built, tested and in use: the server pages, the channel chat and the direct-message page run on it |
| The server's store for it (key packages, groups, commits, ciphertexts, encrypted file pieces): the routes under `/api/e2ee` | Built, tested and live |
| The identity key, device certificates, signed key log, safety numbers | Built, tested and live |
| Letting a person into a server's group by their identity, on an owner's or a moderator's own device, and the list of who can read ([how](design.md#who-is-let-into-a-servers-group)) | Built and tested. It holds on each device from the version that has it |
| The recovery key, its blob on the server, passkey unlock, restoring a device, adding a device through an old one | Built, tested and live |
| The chat origin with no third-party script, a strict policy, the signed build manifest, the service worker that pins it | Built and live: the chat pages run on `chat.thecord.konradsystems.se` |
| Channel and direct messages, replies, reactions, edits, mentions and files sent through MLS | Live, in public channels and direct conversations. While encryption is on there are no pins, and no private channel can be made or written in ([why](../architecture.md#private-channels-as-groups)) |
| The owner's switch of one server, the freeze of its readable history and the purge of it ([how](legacy-purge.md)) | Built and tested. No server has been switched in production; the first run waits for a go |
| The names of a server on encryption kept as sealed bytes, with the row's id as the plain name, and opened on the device | Built and tested, shown by the encrypted app once a server is switched. The forms that make and rename send sealed names, and the owner's device replaces the name key when a member leaves (at once while the server is open there, otherwise the next time it is) |
| A person's new device reading the same history as their first, on the person's approval | Built, tested and live for direct messages |
| Dropping the readable columns and deleting every stored readable message and file | Not built as one step. Each owner switches and purges their own server, and the readable columns still exist |
| Voice keys taken from the MLS group | Built and tested, on a real media server between Chromium and Firefox and not yet in a real Safari: every call is end-to-end encrypted, and there is no other kind ([how](../architecture.md#encrypted-calls)). Not in private channels, which have no calls yet |
| Moderation by signed reports | Built in the server code for direct messages, with no button in the app yet. An encrypted channel message has no report button. The flag still drawn on an encrypted direct message files nothing: the server holds no such message and refuses it. What can be reported is the person, with a reason and a line in the reporter's own words. Only a report of a message stored readably keeps a copy of its text |
| The privacy policy's end-to-end text | Live. It says messages, files and calls are end-to-end encrypted, what the server still sees of them, and that old readable messages stay until a server is purged |
| Signed native apps | Not built. The web client is the only client; its builds are reproducible (see [verify the build](verify-build.md)) |

If a page and the code disagree, the code is right and the page is a bug: please report it (see [SECURITY.md](../../SECURITY.md) for anything that could hurt someone, or open an issue for a wrong sentence).

## What is promised, in four plain statements

1. **Messages and files sent encrypted cannot be read, and calls cannot be heard, from the database, a disk, a backup, a log, the voice server or the network.** Every member of a server has the keys to its calls, also to one they have not joined. This does not cover messages stored readably before encryption was switched on (until purged) or text copied into a report. It holds against the person who runs the server while four things are true: the code they serve is the code published here; whoever let a person into a server compared that person's identity with them first; a device that is new to a server was not led into a group made up for it, which the list of who can read shows ([what is left without these](threat-model.md#what-a-hostile-server-can-still-do-with-the-published-code)); and, for a new contact, you have compared safety numbers. What the server answers about the encryption is not one of them: the chat encrypts messages and calls whatever it is told.
2. **Removing someone stops them reading what comes after.** A person removed from a group gets no key for anything sent after their removal. What they already received stays on their device. Nothing can take readable text back from a device.
3. **The server still knows who is in which group and when things happen.** It does not know what was said in encrypted messages. What it sees is listed in [server-visible-data.md](server-visible-data.md); anything missing there is a bug.
4. **A lost key is final.** Lose every device and the message history is gone; lose the recovery key too and the identity is gone. There is no master key and no back door built in. [The decision](lost-keys.md).
