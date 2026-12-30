# What the server still sees

End-to-end encryption hides **content**. It does not hide that people talk. The server has to route ciphertext, enforce who may fetch what and keep the app working, so it sees the items below. This list is meant to be exact: if you find something the server sees that is not here, that is a bug in this page.

The list describes TheCord after the cut-over. Until the switch is on, the server also holds the readable messages and files, which the cut-over deletes (see [what is in the code today](README.md#what-is-in-the-code-today-and-what-is-still-to-come)).

## What is hidden, for contrast

The text of messages, file contents and file names, the type of a message, replies, reactions, mentions, edits (all inside the ciphertext), and the keys. The `E2ee*` tables hold bytes a browser made, ids, numbers and times, and no column for text, a name or the kind of a message; `src/__tests__/e2ee-privacy.test.ts` fails if one is added and searches a dump taken after a conversation for the text.

## What the server sees

| What | Where it comes from | What reduces it |
|---|---|---|
| **Membership**: who is in which server, channel and direct message and voice room; each person's role; when they joined | The `Member`, `ChannelMember`, `Conversation` and `E2eeGroupMember` tables. The server needs them to route and to enforce. The devices of a group, with their certificates, are listed in `E2eeGroupMember` and `E2eeDevice` | Roles are kept to three. Hiding membership from the server would need anonymous credentials, a heavy change TheCord does not make now |
| **Presence and typing**: whether a person is online, idle or typing, and in which channel | Kept in the running server's memory while a person is connected and never written to the database (`src/lib/realtime/presence.ts`, `typing.ts`); the server also sends them on to the other members, so it sees them in the clear | None yet. They stop when the connection closes |
| **Read markers**: how far a person has read each channel and conversation, so unread counts work | `ChannelRead` and `ConversationRead`: a time per person and channel | None yet |
| **Timing**: when each message, commit, file piece and key request happens, and from which account | The `createdAt` of each row, and the request itself: the server knows which signed-in person asked for what | None. A message row and a commit row have no sender column, but the request that stored it came from a known session. What a commit did also says something of who made it: a device added to a server's group was added by an owner or a moderator, or, with none in the group, by its own person |
| **How far each device has fetched**: for each device in a group, the number of the last message and the epoch it has reached | `E2eeGroupMember.cursorSeq` and `cursorEpoch`, which the device reports so the server can delete what every device has passed | It is a number per device and group, with no time of its own. The ciphertext itself is deleted once all have passed it and it is 30 days old |
| **Sizes**: how large each ciphertext and each file piece is | `E2eeMessage.ciphertext`, `E2eeBlob.size` | Each message is padded to a multiple of 64 bytes (`padding_size(64)` in `src/lib/e2ee/wasm/src/lib.rs`), so the server sees a bucket, not an exact length. Files are cut in pieces of at most 960 KiB |
| **Who fetches what, and when** | The routes know the caller and the group they fetch from | None |
| **Network addresses** | The web server's access log: time, IP address cut to its first 24 bits (IPv4) or 48 bits (IPv6), host name, method, path without its query string, status, size and response time, with no entry for an invite link, kept at most 24 hours (as the privacy policy says). The hosting provider's backups. Clerk, for sign-in. The voice server, for calls | The log keeps no headers, cookies or content. The app and its database hold no readable IP addresses: the newsletter sign-up's rate counter keeps a hash of the caller's address, which the privacy policy treats as personal data. A VPN or Tor on your side helps and is not in our control |
| **Names, profile pictures and server icons** | Stored in the database, readable. Other members see your name; nobody sees your email address | Not hidden in the first version |
| **Server and channel names, until they are sealed** | A new server's name and its first channel's arrive readable in the request that creates it, and are stored readable until the owner's device has sealed them; so is a channel made before that. A server with earlier messages keeps them readable until its owner switches it | [Sealed on the members' devices](legacy-purge.md#the-names), by itself at the owner's first open of a server with no earlier messages. A channel's topic and a server's description are not sealed |
| **Your email address and sign-in** | Clerk, which handles sign-in for all of the owner's sites, holds email, name, sessions and device signals; TheCord copies the email and name when you first sign in | Outside TheCord's control; the privacy policy says so |
| **Second step** | Whether a person has an authenticator app or passkeys, their public keys and use counters; the authenticator secret is stored encrypted and the backup codes as one-way hashes | These are access controls, not content |
| **The key log and device lists** | Each person's signed list of devices and identity public key, in `E2eeKeyLogEntry` and `E2eeDevice`. Public by design: readers need them to check each other | Signed and chained, so a change cannot be hidden from the reader's own device |
| **The recovery blob and its use** | The sealed blob, a hash of a value derived from the recovery key, when it was acknowledged and the count of wrong tries. It cannot be opened without the recovery key, which the server never sees | Fresh second-step proof, rate limit, lock |
| **Invite links** | An invite's secret travels in the fragment of the address (`/invite#<token>`), which a browser never sends to a server, and in the body of a POST. No access log holds it | By design |
| **Reports and evidence**: who reported whom, the reason, the line written and who handled it; for a report of an older readable message a copy of its text; for a signed report that reaches the server, the signed message and the key log | The `Report` table | The signed evidence is deleted after 90 days; the report itself stays |
| **Bans and the moderation log**: who was banned, timed out, removed or given another role, by whom, when, and the reason | `Ban`, `Timeout` and `AuditEntry` | The log holds no message text |
| **Join requests**: who asked to join which server, when, and who refused | `JoinRequest` | An approved request is deleted when the member is added |
| **Blocks**: who has blocked whom, and when | `UserBlock` | Kept until the block is taken back or an account is deleted |
| **Notification settings**: what a person has muted or chosen per server and channel | `NotificationSetting` | None yet |
| **Security log**: sign-ins from a new browser, second-step changes and ended sessions, with a short line and the time | `SecurityEvent` | Holds 12 months |
| **Acceptance of the terms**: which version and when | `User` | None |
| **Limit counters**: how many times a person, or a caller of the newsletter form (under a keyed hash of the address), has done a limited thing in a time window | `RateCounter` and `CallerRateCounter` | One row per kind and window |
| **Newsletter sign-up**: the address, the language, the time and the version of the consent text | `WaitlistSignup` | Not tied to an account |
| **Push**: a browser's push address, its two keys and the language, if notifications to a closed browser are on | `PushSubscription` | The signal sent holds no sender and no text; the browser maker's push service sees that it was sent |
| **Channel topics and server descriptions** | Stored readable | Not encrypted |
| **Database log**: each statement sent to the database, with the database account and program | The database server's log | Holds no values passed along with a statement; files older than 31 days are removed |
| **History pieces**: the encrypted history a person's own device passes to a new one | `E2eeBlob` | The server cannot open them |
| **Calls**: who is in which voice room, when they came and left, whether they have muted or deafened themselves, which of their devices they are on, their network address, and the size and timing of each packet of sound | `VoiceParticipant`, kept while the person is in the room, and the media server, which passes the packets on. The first byte of each Opus frame, which says how it was coded, is readable too | The sound is [end-to-end encrypted](../architecture.md#encrypted-calls). It is sent at one rate through speech and silence and with no loudness beside it, so that a packet's size says nothing of who is speaking, and the app is not told. The one rate was measured in Chromium and not yet in Firefox or Safari. A closed microphone sends nothing, which the media server sees |

## What it means

- Someone who reads the database, a backup or the logs learns **who is in which groups, roughly when they are active, roughly how much they write** and from which addresses, and nothing of what was said.
- Metadata can say a lot. Padding hides exact lengths, not that a message was sent. A statistical attack that watches who sends when across several groups can link senders and recipients; padding does not stop it. The honest limit is that TheCord protects content, not the fact of communication.
- A server that is trusted to enforce roles can be asked by its owner or a court for the above, and has nothing else to give. That is what [no master key](lost-keys.md) means in practice.
