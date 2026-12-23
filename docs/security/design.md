# Design

This page says how TheCord protects what people say and share. The reasons for the choices are in the decision notes, [the library](../decisions/e2ee-library.md) and [the chat origin](../decisions/chat-origin.md); the server's tables and routes are in [the architecture page](../architecture.md#end-to-end-encryption-store). For what is built now and what arrives with the cut-over, see the [table on the index](README.md#what-is-in-the-code-today-and-what-arrives-with-the-switch).

## The idea in one paragraph

Every group of readers has its own keys, held only on the devices of its members. A message is encrypted on the sender's device, travels through the server as bytes the server cannot open, and is decrypted on each member's device. The server stores and forwards ciphertext and enforces who may fetch it, but holds no key to any of it: no master key, no copy for recovery, no key escrow, and no access for the owner. Text, files, replies, reactions, mentions, edits and voice are all content and are all inside the encryption.

## MLS, one group per set of readers

TheCord uses **MLS**, the Messaging Layer Security protocol standardised as [RFC 9420](https://www.rfc-editor.org/rfc/rfc9420). MLS gives a group a shared secret that changes with every membership change, so adding or removing a person is cryptographic, not only a permission on the server.

- **Library.** OpenMLS 0.9.2 (Rust) with its pure-Rust crypto provider, compiled to WebAssembly (`src/lib/e2ee/wasm`, built with `wasm/build.sh`; the built module is committed so nobody needs Rust to run the app). It runs in a dedicated worker (`src/lib/e2ee/worker.ts`). The module is checked against the RFC 9420 test vectors for its ciphersuite (`src/__tests__/e2ee-vectors.test.ts`).
- **Ciphersuite.** `MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519` (0x004F) and nothing else: the key agreement is the hybrid of ML-KEM-768 (a post-quantum KEM) and X25519, so a recording of today's traffic stays unreadable to a future quantum computer. The AEAD, hash and signature are those of the classical suite 0x0001 (AES-128-GCM, SHA-256, Ed25519). The number and the suite come from the IETF draft `draft-ietf-mls-pq-ciphersuites`, which OpenMLS ships behind a draft flag. Key packages of another suite are refused.
- **One group per set of readers.** A group is the set of devices that may read something: a server's members, the readers of a private channel, the two people of a direct message. Each group has its own tree and its own keys; there is no key shared between groups and no global key. The server's `E2eeGroup` table has no column that could hold a key.
- **Every membership change is a commit.** Adding a device sends the group a commit and the newcomer a welcome; removing a device sends a commit that the removed device cannot use. Each commit moves the group to a new epoch with new keys. The server accepts a commit only if it is built on the group's current epoch (a compare-and-swap in `POST /api/e2ee/groups/[groupId]/commits`), so two commits cannot both take one epoch.
- **Removal.** A device that has been removed is not given the keys of the epochs after its removal, so it cannot read anything sent after it. It keeps what it had already received; see [the threat model](threat-model.md).
- **Joining.** A device is added by a commit and reads **nothing from before it was added**: the keys of earlier epochs are never given to it. That holds for a new member and for a new device of someone already in the group. A device asks to join a group of a server its person is a member of (`pending-joins`), and a member's device adds it (`admitPending` in `src/lib/e2ee/engine.ts`). The server checks that the asker is a member of the server (and, for a private channel's group, listed on it); the cryptography decides who can read. A person comes in through an invite as a request that an owner or a moderator approves, and only an owner's or a moderator's device may add someone else's device to a group of a server (the commit route refuses anyone else, 403). A link that leaks yields a pending request and nothing a member reads.
- **Healing.** A device renews its own keys with an update commit (`commit` in `src/lib/e2ee/engine.ts`), so a device whose keys were stolen once stops being readable by the thief after its next update.
- **Padding.** The group is configured to pad every message to a multiple of 64 bytes (`padding_size(64)` in `src/lib/e2ee/wasm/src/lib.rs`), so the server sees a size bucket, not the exact length.
- **Past epochs.** A device keeps the keys of the eight latest past epochs (`MAX_PAST_EPOCHS`), so a message sent just before a commit can still be read when it arrives just after.

## Devices and the identity key

A person is several devices (up to ten at a time, `MAX_LIVE_DEVICES` in `src/lib/e2ee-server/limits.ts`). Each device has its own MLS keys. What ties them to one person is the **identity key**, one Ed25519 key per person, made in the browser.

- The identity key signs a **certificate** for each device and every change to the person's list of devices (`src/lib/e2ee/identity.ts`). A reader adds a device only if its certificate verifies against the person's identity key *and* the person's signed list names it. A server that invents a device for someone finds that the readers refuse it (`DeviceNotCertifiedError`).
- Each person has an append-only **key log** on the server (`E2eeKeyLogEntry`), each entry signed and chained by hash to the one before. Readers check the chain and every signature, and pin the first identity key they see for a person. If a person's key later changes (they started over, or the server tried to substitute one), the client refuses to add them until the reader accepts the change, and shows the old and new **safety number**.
- **Safety numbers** are sixty digits, the same on both phones, with a QR form, so two people can check in person that nobody sits between them.
- What this does not do yet: it cannot tell a log that was cut short from one that has not grown, and it cannot show two readers different logs. That needs witnesses or gossip between readers. The first sight of a person is trust on first use.

## What a device keeps, and how

A device keeps its keys, its groups and the messages it has read in one record in the browser's IndexedDB, sealed with AES-256-GCM under a non-extractable key the browser holds (`src/lib/e2ee/vault.ts`). This protects the stored bytes (a copied profile folder, a backup of the browser's data). It does not protect against code running in the page that holds the keys, nor against someone using an unlocked browser profile; [the web client's limit](web-client-limit.md) is about the first. Only one tab writes at a time, guarded by a Web Lock.

## Recovery

A person's history lives on their devices and nowhere else. What the server can hold for them is a **recovery blob**: the identity key, sealed on the device with a key derived from a **recovery key** shown once, as eleven groups of five characters with a check, when the person first sets up (`src/lib/e2ee/recovery.ts`). The server keeps the sealed blob and a hash of a value derived from the recovery key, never the key. Setup refuses to store anything until the person has ticked that losing every device and the key loses the history.

- **What restores.** The recovery key (or a passkey registered with the PRF extension, which wraps the recovery key) restores the person's *identity*: the same identity key, so the key log, the safety numbers and every contact's pin are unchanged, and a new device is certified. It does **not** restore messages.
- **Guarding the blob.** The server releases the blob only after a fresh second-step proof (younger than ten minutes), a rate limit, a lock that sets in after ten wrong proofs and the proof itself. Even so, the blob is useless without the recovery key, which the server never sees.
- **A new device through an old one.** A new device shows a ten-character code that is a hash of its whole request; the person types it on a device that already holds the identity, which certifies the new device and sends it the identity sealed to a key only the new device holds. A server that changed the request finds nothing to approve.
- **If everything is lost.** The person can start over with a new identity; every contact is warned that the key changed. See [lost keys](lost-keys.md).

## Files

A file is encrypted on the sender's device and uploaded in pieces of at most 960 KiB as bytes (`E2eeBlob`, `POST /api/e2ee/groups/[groupId]/blobs`); the key to open it travels inside a message, never beside the file. The server stores the pieces, limits them (256 MiB and 1000 pieces per person) and lets members of the group fetch them. It knows a piece exists, its size, when it was stored and who stored it; it does not know the name, the type or the content.

## Voice

Voice is protected on the same terms as text: the media keys for a voice room come from the room's MLS group (the MLS exporter), so a person who is not in the group has no key and the media server relays packets it cannot decode. **This is not built (card #1083, parked)**: voice calls run, but only the transport to our voice server is encrypted, so that server can hear a call (`src/lib/voice/livekit-transport.ts` creates the room with no media encryption). The privacy policy says calls are not end-to-end encrypted yet. Once the keys come from the group, the media server will still see the room, identities, timing and packet sizes ([the list](server-visible-data.md)).

## Moderation without reading

The design is that moderation never needs the text. A server's owner and moderators keep their powers over membership (removing, banning, timing out), which act on who is in a group and not on what was said. A report is signed by the reporter's device and carries only what the reporter chooses to show; reports go to contact@konradsystems.se, and the copy of the message that comes with a report is deleted 90 days after the report was made while the report itself stays. **No moderator can read a group they are not in, and nobody has hidden access.** With the encryption on, no role reads a private channel: the owner and the moderators read it only when they are listed on it, like anyone else, because a private channel is a group of its listed members' devices. Only the owner makes a private channel public, which is written to the moderation log and closes the channel's group, so what it held is not handed to the people it is opened to. A person who loses access (kicked, banned, left, taken off the list, demoted off a list) is cut off by the server at once and taken out of the tree by the next commit of an owner's or a moderator's device ([how](../architecture.md#private-channels-as-groups)). The reports part of this arrives with the cut-over: today's reports hold a copy of the reported text (`Report.targetText`) and belong to the plaintext app, which the cut-over replaces.

## The code that does it

| Where | What |
|---|---|
| `src/lib/e2ee/` | The browser package: `engine.ts` (the operations), `worker.ts`, `vault.ts`, `identity.ts`, `recovery.ts`, `enrol.ts`, `wasm/` |
| `src/lib/e2ee-server/` | The server's checks: access, size limits, the switch |
| `src/app/api/e2ee/` | The routes |
| `prisma/schema.prisma` | The `E2ee*` tables: bytes, ids, counters and times only |
| `src/__tests__/e2ee-privacy.test.ts` | Fails if a table gets a column that could hold text, and searches a database dump taken after a conversation for the text |
