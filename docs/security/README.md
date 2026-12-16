# Security and encryption

TheCord is built so that the people in a group are the only ones who can read what the group says or shares, and so that the person who runs the server is not an exception. These pages say how that works, what it protects against, what it cannot, and what the server still sees. They are written for anyone who wants to check the claims, not only for programmers, and every claim names the file in this repository that makes it true.

| Page | What it answers |
|---|---|
| [Design](design.md) | How messages, files and voice are protected: MLS per group of readers, devices, the identity key, the recovery key |
| [Threat model](threat-model.md) | Who might attack, what each one gets, and what nobody can promise |
| [What the server still sees](server-visible-data.md) | The exact list of what is not hidden: who is in which group, when, how big, from which address |
| [The limit of the web client](web-client-limit.md) | Why a web page is weaker than an installed app, in one honest paragraph, and what narrows the gap |
| [The cut-over of a server](legacy-purge.md) | The switch, the freeze of the old messages, the purge and its 7-day window, the sealed names, and the production run |
| [Lost keys mean lost history](lost-keys.md) | The decision that nobody, the owner included, can restore what a person loses with every device and the recovery key |
| [Verifying the build](verify-build.md) | Steps to check that the code the chat origin serves is the code in this repository |

## What is in the code today, and what arrives with the switch

TheCord's end-to-end encryption ships as **one cut-over**, not in stages. The code lands in this repository early but dark, behind one switch (`E2EE_ENABLED`, read in `src/lib/e2ee-server/flag.ts`) that is off in production. While it is off, TheCord behaves exactly as it did before: **messages and files are still stored readable by the server, and voice is not encrypted.** The privacy policy says so, and it changes in the same release that turns the switch on. At the cut-over, one flip turns the encrypted clients on, and the same release drops the readable columns and deletes every stored readable message and file. There is no period in production in which both exist.

These pages describe the design as it will run after the cut-over. So that nothing here is read as more than it is, each page marks what exists in the code now. This table is the short version, and it is kept in step with the code:

| Part | State |
|---|---|
| MLS (RFC 9420) in the browser: OpenMLS 0.9.2 compiled to WebAssembly, run in a worker, state sealed on the device | Built and tested, used by no page yet |
| The server's store for it (key packages, groups, commits, ciphertexts, encrypted file pieces): the routes under `/api/e2ee` | Built and tested, answers 404 while the switch is off |
| The identity key, device certificates, signed key log, safety numbers | Built and tested, behind the switch |
| The recovery key, its blob on the server, passkey unlock, restoring a device, adding a device through an old one | Built and tested, behind the switch |
| The chat origin with no third-party script, a strict policy, the signed build manifest, the service worker that pins it | Built, behind the switch and `CHAT_ORIGIN` |
| Channel and direct messages, replies, reactions, edits, mentions and files sent through MLS | Arrives with the cut-over. Today they are the plaintext messages of the app |
| The owner's switch of one server, the freeze of its readable history and the purge of it ([how](legacy-purge.md)) | Built and tested, behind the switch. The production run waits for a go |
| The names of a server on encryption kept as sealed bytes, with the row's id as the plain name, and opened on the device | Built and tested, behind the switch. The screens that show them are the encrypted app's, which arrives with the cut-over |
| A person's new device reading the same history as their first, on the person's approval | Built and tested for direct messages, behind the switch |
| Dropping the readable columns for every server and deleting every stored readable message and file at once | Arrives with the cut-over |
| Voice keys taken from the MLS group | Arrives with the cut-over. The code has no voice yet |
| Moderation by signed reports | Arrives with the cut-over. Today's reports hold a copy of the reported text and are read by the server |
| The privacy policy's end-to-end text | Arrives with the cut-over. Today's policy says messages are not end-to-end encrypted, which is true until then |
| Signed native apps with reproducible builds | Not built. The web client is the only client |

If a page and the code disagree, the code is right and the page is a bug: please report it (see [SECURITY.md](../../SECURITY.md) for anything that could hurt someone, or open an issue for a wrong sentence).

## What is promised, in four plain statements

1. **Against everyone who can read the database, a disk, a backup, a log, the voice server or the network, the content is unreadable.** That includes the person who runs the server, as long as the client code they serve is the code published here. [The web client's limit](web-client-limit.md) is about the exception.
2. **Removing someone stops them reading what comes after.** A person removed from a group gets no key for anything sent after their removal. What they already received stays on their device. Nothing can take readable text back from a device.
3. **The server still knows who is in which group and when things happen.** It does not know what was said. [The list](server-visible-data.md) is exact.
4. **A lost key is final.** With every device and the recovery key gone, the history is gone. There is no master key and no hidden access for anyone. [The decision](lost-keys.md).
