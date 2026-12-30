# Threat model

This page says what TheCord protects, against whom, and what no design can promise. It describes TheCord after the cut-over; see [what is in the code today](README.md#what-is-in-the-code-today-and-what-is-still-to-come) for what exists now.

## What is required

1. Only the members of a group read or hear what the group says or shares: text, files and voice.
2. Each group has its own key, and everything meant for the group is encrypted with it.
3. A person who loses access loses it at once, through a key change.
4. Not the server, the database or the owner can read it.
5. The encryption is between the clients; the server holds no key.
6. Abuse is handled without reading content.

## Four things that need plain words

1. **"Not even the owner" holds against an operator who only watches. Against one who acts, it has limits.** The largest is changed code, against which the web client fails; the others need no changed file and are listed under [what a hostile server can still do](#what-a-hostile-server-can-still-do-with-the-published-code). The server serves the web client's JavaScript. An operator who ships altered code to one person can read that person's messages, whatever the cryptography underneath. Against database, disk, backup, log, voice-server and network access, the encryption fully delivers for messages and files; calls are not end-to-end encrypted yet, so the voice server can hear them. Against code delivery, only an independently verified client delivers it. [The web client's limit](web-client-limit.md) says what narrows this and what does not.
2. **"Lose access immediately" means: nothing sent after the removal is readable by the removed person.** What they already received stays readable to them. Nothing can recall text from a device. Forward secrecy protects past network traffic against a later key theft; it cannot protect a local message store against its own device.
3. **"The server holds no access to the data" means content.** The server still routes ciphertext, so it keeps the membership graph, who sends and fetches what and when, the sizes and the addresses. [The exact list](server-visible-data.md).
4. **A lost key is final.** [The decision](lost-keys.md): with every device and the recovery key gone, nobody can restore the history.

## Adversaries and the verdict for each

| Adversary | What they get |
|---|---|
| **Someone who reads the database, a disk, a backup or a log**, including through an injection flaw | Ciphertext and the metadata on [the list](server-visible-data.md), for everything written after the cut-over. Before it, messages are readable, and the cut-over deletes them |
| **The operator on the machine** (root, a shell in the container, a database client) | The same, and today the sound of calls too, because the voice server runs on this machine. They can also read the secrets the server holds, such as the sign-in provider's key, and so open sessions as any person, which yields no readable messages or files, since keys are on devices. They cannot make the readers accept a device of their own: adding one needs a certificate signed by the person's identity key, which the server never holds |
| **An operator or attacker who can change the JavaScript the server serves** | Can read the plaintext of any person who loads the altered code. Detectable only by someone who verifies the build ([steps](verify-build.md)); the service worker's pin catches a change after a person's first visit. This is the web's limit, not something the web client can fix from inside |
| **The voice server's host** | Sees the room, identities, timing and packet sizes, and today the audio too, because calls are not end-to-end encrypted yet (card #1083, being built) |
| **A former member** | Gets no keys for anything after their removal. Keeps everything they received before it |
| **A malicious member** | Can leak anything they can read, by screenshot, by copying or by sharing a key. No technique stops that. What exists is accountability: at the cut-over, reports are signed by the reporter's device, and a member can report what they receive |
| **A member who posts a commit that says one thing to the server and does another** | The server stores it, since it cannot read it, when it takes a commit from that person at all: in a group of a server from an owner or a moderator, from anyone else only as a removal that is owed or, with no admin's device in the group, as the adding of their own device; in a direct conversation from either person. Every other device reads who made it and what it adds and removes, and does not apply a removal the server was not told of, or an addition its maker may not make; while the commit is the newest, an addition the server was not told of is refused too ([the design](design.md#mls-one-group-per-set-of-readers)). The group then stands still: an owner or a moderator can break a group this way at any time, and a member can when one of those two cases is open to them (anybody leaving, being removed or taken off a channel's list opens the first, so two members acting together can open it); a server's owner can restart it, and a direct conversation has no restart. After a later commit an unlisted addition by an owner, a moderator or the person themself cannot be told from a device that has gone since, so it is applied, and the leaf is taken out before anything is sent to the group. Telling the server of more than a commit does is not detected: the server's list then differs from the tree until a removal or a restart. Who is an owner or a moderator is the server's word, so a server working with the member can grant them that; it cannot make devices take a key no signed log names. A device that was away judges an old commit by today's list and by the owners and moderators it last saw, so one case stops it wrongly: a moderator added a device, was demoted, and that device has gone too, all while it was away |
| **A compromised device** | Reads what that device holds and what it receives until it is removed. Nothing renews its keys on a schedule, and in a server's group only an owner or a moderator can make a commit that renews their own, so for a member it is removal that ends it. The server serves a revoked device nothing by its id at once, and tells the owners and moderators, whose device takes its leaf out; a member's cannot, so until one of them has a page open, the leaf's keys still open what is sent, for whoever can still fetch it |
| **A member who tries to wear a group out** | The server takes hardly any commit from a member (above). A person holds five devices and registers five a day, so devices cannot be churned, and a second device is refused when the seats left are needed for people with none, so nobody can fill the 250. The day's count is kept in the running process and a restart forgets it. An owner or a moderator is trusted with all of this |
| **A network attacker** | Sees TLS-protected traffic. The ciphertext inside is protected again by MLS |
| **A server that withholds or reorders commits or messages** | Can cause delay and splits, because it decides what is delivered and when. It cannot read new epochs. A commit is accepted only if it is built on the group's current epoch (`POST /api/e2ee/groups/[groupId]/commits`), so two commits cannot take one epoch, and a client that loses the race catches up and makes its commit again |
| **A server that says the encryption is off** | Nothing readable. The published chat client is only served where the encryption is on, and it encrypts every message, edit, reaction and file and searches on the device whatever the server's answers say: the code that sends readable ones is not in its files. An answer that calls a channel or a conversation unencrypted stops the composer, and the person is told. So does a readable name for a server whose sealed name the device has opened before, and no name is sent then. A readable message put on the live stream is not drawn |
| **A server that puts a third person in a direct conversation** | Nothing sent after it. The device keeps who a conversation is with and which group it has, and stops when the server names another. Before each message it checks that every device in the group belongs to one of the two by their signed lists, and sends nothing otherwise |
| **A server that adds a member of its own making to a server's group** | What is sent there from then on. See [below](#what-a-hostile-server-can-still-do-with-the-published-code) |
| **A server that substitutes a person's key** | The readers pin the first identity key they see for a person and check every device against that person's signed, hash-chained key log; a change blocks adding that person until the reader accepts it, and the client shows the old and the new safety number to compare. The first sight of a person is trust on first use, and a log cut short cannot be told from one that has not grown (there are no witnesses yet) |
| **Someone who steals a person's sign-in** | The sign-in provider's session is not enough for TheCord: a second step (authenticator app or passkey) is required for every account, and the recovery blob needs a fresh second-step proof, a rate limit and a lock. Keys stay on devices, so a stolen session yields ciphertext. Registering a device needs a fresh proof, and a new device is certified by a device that already holds the identity |

## What a hostile server can still do with the published code

An operator who changes no file of the chat, and only lies in what the server answers, has these left:

- **Add a member to a server.** Who is a member is the server's word. An account the operator made, with an identity and devices of its own, asks into the server's group like anybody who was approved, and an owner's or a moderator's device lets it in without asking the person. From then on it reads what is written in the server's channels, and nothing from before. The member list comes from the server too, so it need not show the account. Nothing in the app shows today who the group really holds.
- **Stand in for a new contact.** The first key a device sees for a person is trusted until the two compare safety numbers. The name beside a conversation is the server's word as well.
- **Hold back, delay and reorder**, and make the composer stop by saying what is not so. That loses messages or time, and shows no text.
- **Read what is sent readable by design**: the name of a server and its channels until the owner's device has sealed them (the forms say so where the name is typed), channel topics, server descriptions, the reasons and notes typed in moderation and reports, and calls ([the list](server-visible-data.md)).
- **Tell a new browser less than an old one knew.** What a device remembers of a server is in that browser. One that never opened the server's sealed name cannot tell that a readable one is wrong; the form still says that the name is readable.
- **Show false old messages.** What was written before the encryption is shown from the server, in a list labelled as not encrypted, and nothing proves who wrote it.

## What the encryption does not do

- It does not hide that people talk ([the list](server-visible-data.md)).
- It does not protect a device. Someone with the unlocked device, or malware on it, reads what the person reads.
- It does not recall anything. A message that was delivered cannot be unread.
- It does not stop a member from copying what they see.
- It does not make the web client as strong as a verified app; there is none yet.
- It does not cover the sign-in provider (Clerk): the provider holds email, name, sessions and device signals for all of the owner's sites. That is outside TheCord's control, and the privacy policy says so.

## Abuse without reading

The server enforces what it can see: who may join, roles, bans, time-outs, rate limits on keys, commits, messages and files, and size limits (`src/lib/e2ee-server/limits.ts`). A person can block another and report a message; at the cut-over a report of a direct message carries what the reporter shows, signed by its sender, goes to the person who runs TheCord and keeps its copy of the message for 90 days. No one reads a group they are not in.
