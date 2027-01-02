# How TheCord is built

For the developer: what the product does, how to run a copy, the settings and limits, where the code is, how it is tested and why it is built this way. The [README](../README.md) says what TheCord is, [architecture.md](architecture.md) how it works, [routes.md](routes.md) and [data-model.md](data-model.md) list what the code has, and [security](security/README.md) has the encryption.

## Features

What a person can do, and the rules they meet. How each works is in [architecture](architecture.md); who may do what is the [role matrix](architecture.md#roles-and-permissions-rbac).

**Getting in.**

- **Sign-in** goes through Clerk, with a Google account or an email address and a password, followed by TheCord's own second step: an authenticator app (a QR code or a typed key, ten single-use backup codes, five wrong codes lock it for fifteen minutes) or a passkey. A person with none sets one up first. Downloading your data, deleting your data or the shared sign-in, handing over or deleting a server, replacing an invite, changing a role, banning, adding an authenticator app, and adding or removing a passkey ask again when the last proof is older than ten minutes, and refuse a session opened on someone's behalf. No text message is sent. The code is six boxes over one real field (paste and a phone's one-time-code suggestion work), and a backup code swaps them for a plain field.
- **Terms.** Every account accepts the terms once and confirms it is at least 13, and again when the terms get a new version ([the gate](architecture.md#security-layers)). The screen has the two ticks, a sign-out, the data export and the two deletions, and accepting shows the page the person came for.
- **Invites** are links that expire, can be limited to a number of people and can require an owner's or a moderator's approval, which with the encryption on every one does ([how](architecture.md#invites)). They see how many wait on the server list and on the server's page, and whoever waits is led to setting up their encryption meanwhile. The link opens a card with the server's name and a Join button (and the member count, where the name is not encrypted), and an invite can be pasted on the servers page instead.
- **Closed beta.** `BETA_CLOSED` closes TheCord to new people. While it is on only listed testers get in, and everyone else can leave an address for one message when TheCord opens ([how](architecture.md#closed-beta)).

**Servers and channels.**

- **Servers for closed groups.** Creating one takes a name and a choice of who may write: everyone, or "Guests read only". Someone in no server sees two ways in, create one or join with an invite; the list shows the server joined last first. An owner nobody has joined yet has a button in the empty chat that opens the server's menu at the invite link. There are three roles: Owner, Moderator and Guest. The member list says Owner or Moderator under a name, and nothing under a guest's.
- **Text channels** are listed as `# name`; every server starts with `general`. The owner adds, renames, reorders and deletes them (delete is confirmed on the button, and the last channel stays), and everyone with the server open sees the change at once. Names are lowercase letters, digits and dashes (å, ä and ö included, up to 32 characters); a space turns into a dash as it is typed. The arrow keys, Home, End and Enter work in the list, Alt + Up and Alt + Down move between channels, and every channel has its own address.
- **Private channels** are read by the people on their list, and to everyone else do not exist: not in the channel list, unread, search, notifications, the live stream or files. A private channel shows a lock, and a server keeps at least one public channel. While encryption is on, none can be made or written in ([why](architecture.md#private-channels-as-groups)).
- **Voice channels.** The owner adds one; a member joins, talks, mutes the microphone or the sound, and sees who is there and, in the call, who speaks. Under Sound settings they choose the microphone and switch echo cancellation, noise suppression and automatic level, for this device only. Every call is [end-to-end encrypted](architecture.md#encrypted-calls). On a phone a dock keeps those buttons in the drawer while another channel is read ([how](architecture.md#voice)).
- **Pictures and identities.** A profile picture and a server icon (PNG, JPEG, GIF or WebP, up to 2 MB), with the first letter of the name as the fallback, on [a colour of the person's or the server's own](architecture.md#colours-and-the-two-themes). A server's owner sets a description (240 characters) and a topic per channel (120), renames the server, and deletes it after typing its exact name.

**Messages.**

- **Live.** New, edited and deleted messages reach everyone within a second; "Reconnecting…" shows after three seconds without a connection, and nothing is missed or shown twice. Text a person has started to write stays in the browser until it is sent.
- **Replies, reactions and formatting.** A reply quotes the message it answers, and clicking the quote goes to it. A reaction is a chip with a count and the names on hover and focus; the picker searches in English and Swedish and works offline. **Bold**, *italic*, `inline code`, code blocks and http(s) links are drawn; anything else, HTML included, is shown as typed. An edited message says (edited). The day is named where a new one begins, and a message of up to three emoji alone is drawn large, without a bubble. R replies to the message in focus and Escape cancels. A guest of a read-only server can neither reply nor react. Direct conversations have replies and reactions too.
- **Deleting** a message asks under it first (there is no browser confirm box), one's own and, for an owner or a moderator, somebody else's. No reason is asked for and nothing is logged, since the server cannot tell a deletion from another message.
- **Unread and mentions.** Counted on the person's own device. A channel with unread messages shows its name in full colour with a dot, a mention adds a mustard count, and the tab title carries the server's mentions. Typing @ lists the members.
- **Online, idle and typing.** The member list has two parts, who is online and who is not, with the owner and the moderators first in each. A dot marks online (green) and idle (half mustard), and a line under the message box says who is typing.
- **Links.** Every message in a channel has Copy link, which opens the channel at that message.
- **Search.** Ctrl + K, or / when no field has the focus, moves to the box. The search runs on the device, over the messages it has received; from two characters the results open over the chat, newest first, 25 at a time, with the match marked. Filters: author, channel and date. Arrows and Enter open a hit in its place, Escape closes.
- **Direct messages** between two people who share a server: the message button on a member opens the conversation, the list of conversations counts the unread, and sending stops when they no longer share one. The history stays readable.
- **Images and files.** Up to 5 files of 25 MB on a message, in a channel or a direct conversation, each encrypted before it is uploaded. Pictures show as thumbnails and open in a viewer (Escape, a tap outside, a swipe, arrow keys); every other file is saved.
- **Notifications.** Per server and per channel: all messages, mentions only (a mention of you or a reply to you) or muted, kept on the account. A muted channel has no dot and no count. A browser that turned it on in Settings is alerted, with the same words for every message, of a direct message, a mention or an answer, unless the server is muted ([how](architecture.md#live-updates)).
- **Encryption.** With `E2EE_ENABLED=true`, channel messages, direct messages, files and calls are end-to-end encrypted, and search and unread are worked out on the device. Without it there are no messages at all, and the chat says so ([what is and is not built](security/README.md#what-is-in-the-code-today-and-what-is-still-to-come)).

**Moderation and safety.**

- **Member management.** The owner promotes and demotes; owners and moderators remove, time out (a minute up to a week) and ban on one ladder, each with its entry in the moderation log, which they read in the server's settings beside the ban list.
- **Leaving and handing over.** A guest or a moderator leaves from the server's header. The owner hands the server to another member first. An account that owns a server with other members is not deleted until each is handed over or deleted.
- **Blocking and reports.** Block a person from a message, their row or a conversation; take it back there or in Settings. Report a person with one of six reasons and a line of up to 300 characters; a single message has no report button. A server's owner and moderators handle its reports on a page of their own, and a report about the owner also reaches the person who runs the site.
- **Suspending an account.** Whoever runs the site suspends an account that breaks the terms, and lifts it, with a script ([the manual](suspending-an-account.md)). The person reads why, and keeps the way to their data.

**Around it.**

- **Light and dark.** TheCord follows the device, or the person's choice in Settings, which is kept in that browser ([how](architecture.md#colours-and-the-two-themes)).
- **Made for a phone.** At 768 px and under the server page is three panels you swipe between: drawer, chat and members ([how](architecture.md#the-server-page-and-the-messages-on-a-phone)).
- **Swedish and English**, one address per language ([routes](routes.md#pages)).
- **Your data is yours.** Export or delete it in Settings, and other members never see your email address ([privacy and data](privacy-and-data.md)).
- **Public texts:** privacy policy, terms, community guidelines, report, notice-and-action, accessibility and licences pages.

## Product rules

A change has to keep both.

- **Every join is approved by a person.** An owner or a moderator accepts each request before the one who asked is a member. The code holds this while `E2EE_ENABLED=true`, and there the approval is for the person's identity key and made on the approver's own device ([how](security/design.md#who-is-let-into-a-servers-group)). A device on this version adds nobody to a group on the server's word alone, or on what it remembers from another group; [the threat model](security/threat-model.md#what-a-hostile-server-can-still-do-with-the-published-code) lists what a server that lies can still do; with it off, as on a local copy, approval is a setting of each server ([invites](architecture.md#invites)).
- **There is no public directory of servers.** No page and no route lists servers to people outside them. The way in is an invite link.

## Quick start

Runs on your machine with the demo login, so you need no accounts and no keys. You need [Node.js](https://nodejs.org) 22, [pnpm](https://pnpm.io) 10 and a PostgreSQL database (production runs PostgreSQL 16).

```bash
git clone https://github.com/konrad-dahl/TheCord.git
cd TheCord
pnpm install                      # postinstall generates the Prisma client

export DATABASE_URL="postgresql://user:password@localhost:5432/thecord"
export DIRECT_URL="$DATABASE_URL" # same value as DATABASE_URL
export AUTH_MODE=demo             # demo login on the server
export NEXT_PUBLIC_AUTH_MODE=demo # and in the browser

pnpm exec prisma migrate deploy                # create the tables
psql "$DATABASE_URL" -f prisma/preview-seed.sql # invented users, servers and channels
pnpm dev
```

Open <http://localhost:3000>. The switcher in the header picks one of the seven demo users (`dev`, `alice`, `bob`, `carla`, `dmitri`, `eun`, `frida`) or "Signed out", through the `demo_user` cookie. Five of them have accepted the current terms (`TERMS_VERSION`). Eun accepted an older version and Frida has accepted nothing, so picking either shows the acceptance screen in place of the app; after Frida accepts she sees the first-time view, because she is in no server. The others have servers in different roles, which makes the role rules easy to try; "Signed out" shows the start page. A name that is not in the list (a new `demo_user` cookie value) creates a user who has accepted nothing. Every row in the seed is made up. It holds no messages, since the server has none it could read; to write any, set `E2EE_ENABLED=true` and set up a device as each user. The demo login is for development: it runs under `pnpm dev` (and in the tests), and a production build (`pnpm build`, the image) holds none of it.

To sign in for real during development, leave the two demo variables unset and set your own Clerk development keys: `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and `AUTH_ALLOWED_ORIGINS` (for example `http://localhost:3000`). [CONTRIBUTING.md](../CONTRIBUTING.md) has the checks a change must pass.

## Configuration

The settings the app reads from its environment, and when each one is needed. The app runs as [one instance](architecture.md#live-updates).

| Variable | When | What it holds |
| -------- | ---- | ------------- |
| `DATABASE_URL` | always | The PostgreSQL connection string. The app reads and changes rows and never the schema, so in production it is an account with those rights only; the migrations run with the owner's. |
| `DIRECT_URL` | always | The same value as `DATABASE_URL`. |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk sign-in, at build and at run | Clerk's publishable key. |
| `CLERK_SECRET_KEY` | Clerk sign-in | Clerk's secret key. A production process stops at start without it. |
| `AUTH_ALLOWED_ORIGINS` | production | Comma-separated origins a session token must be issued for, so a token from another app is refused; also the only `Origin` a POST, PUT, PATCH or DELETE under `/api` is accepted from. A production process stops at start without it. |
| `TWO_FACTOR_KEY` | always (every sign-in but the demo login of a development process) | 32 random bytes as base64 (`openssl rand -base64 32`): it seals the authenticator secrets, keys the hash of the backup codes and signs the proof cookie and the chat origin's ticket and cookie, each with its own derived key. Losing it, or changing it without listing the old one, turns every authenticator app off in effect (the secrets cannot be opened) and ends every proof. Without it a request that needs the second factor is answered 503. |
| `TWO_FACTOR_KEY_PREVIOUS` | while `TWO_FACTOR_KEY` is being changed | The key `TWO_FACTOR_KEY` held before ([changing the key](#changing-the-application-key)). Nothing new is sealed or signed with it. A value that is not 32 bytes of base64 is answered 503 like a missing key. |
| `CALLER_HASH_KEY` | production | A server secret of 32 characters or more (`openssl rand -base64 32`) that keys the HMAC-SHA-256 of the caller's address in the newsletter sign-up's rate counter (`callerKey`, `src/lib/beta.ts`). A production process stops at start without it. Development and the tests use a fixed value. Changing it makes the stored counters stop matching, which costs nothing: a counter is deleted a day after its window ends. |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS` | passkeys | The relying party id (the host name, `thecord.konradsystems.se` in production, `localhost` otherwise) and the comma-separated origins a passkey may be used from (`https://<id>` in production, `http://localhost:3000` otherwise). A passkey is bound to the id, so changing it orphans every registered passkey. With the chat origin on (`E2EE_ENABLED=true` and `CHAT_ORIGIN`) the chat origin is added to the origins by the code, so a passkey works there under the same id. |
| `E2EE_ENABLED` | end-to-end encryption | `true` turns on the routes under `/api/e2ee` ([the store](architecture.md#end-to-end-encryption-store)), the browser package and its screens. Unset, every one of those routes answers 404 and there are no messages, files or calls: no other route takes one, and the chat says that the encryption is switched off. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push to a closed browser | With `E2EE_ENABLED=true`, a P-256 key pair (the public key as the 65 bytes of an uncompressed point, the private key as the 32-byte scalar, both base64url) and a `mailto:` or `https:` contact. Without all three nothing is sent and the settings page offers no button. A pair is made with `node -e "const e=require('crypto').createECDH('prime256v1');e.generateKeys();console.log(e.getPublicKey('base64url'),e.getPrivateKey('base64url'))"`. See [Web Push](architecture.md#encrypted-direct-messages). |
| `CHAT_ORIGIN`, `MAIN_ORIGIN`, `BUILD_MANIFEST_DIR`, `BUILD_MANIFEST_PUBLIC_KEY` | the chat origin | With `E2EE_ENABLED=true`, `CHAT_ORIGIN` (`https://chat.thecord.konradsystems.se`) turns on the [second origin](architecture.md#security-layers) the chat client runs on. `MAIN_ORIGIN` is the main origin when it is not the site's own address. Both origins must be in `AUTH_ALLOWED_ORIGINS`; the server refuses to start otherwise. `BUILD_MANIFEST_DIR` (default `./build-manifest`) holds the [published build manifest](build-verification.md) and its signature, and `BUILD_MANIFEST_PUBLIC_KEY` the owner's public key, if it is not in that folder as `build-key`. With either of the first two unset nothing changes. |
| `BREVO_API_KEY`, `MAIL_FROM`, `MAIL_FROM_NAME`, `BREVO_API_URL` | security mail | `BREVO_API_KEY` is the Brevo key (never committed; kept in the server's environment). Unset, no mail is sent and nothing else changes. With it set, an event of the security log marked as an alert is mailed to the person through Brevo's transactional API (`POST https://api.brevo.com/v3/smtp/email`, see [Security log](privacy-and-data.md#privacy-and-data)); the container must be allowed to reach `api.brevo.com` over HTTPS. `MAIL_FROM` is the sender, an address Brevo has verified (default `security@thecord.konradsystems.se`), `MAIL_FROM_NAME` its name (default `TheCord`), `BREVO_API_URL` the endpoint if it is not Brevo's own. |
| `BETA_CLOSED` | closed beta | `true` closes TheCord to everyone but the testers below. Unset, empty, `false`, `0`, `no` or `off` leaves it open as it always was; any other value closes it, so a typo never opens it. Read on every request. See [the architecture page](architecture.md#closed-beta). |
| `TESTER_EMAILS` | closed beta | Addresses, separated by commas, semicolons or spaces, each compared exactly (any case) with the person's verified email. With `BETA_CLOSED` on and both lists empty nobody is let in. |
| `TESTER_DOMAINS` | closed beta | Domains (`konradsystems.se`, with or without a leading @), each compared exactly (any case) with the part after the @ of the verified email; a subdomain is not the domain. Production lists `konradsystems.se`, so proof users made through Clerk's backend with a verified address there can test. |
| `AUTH_MODE`, `NEXT_PUBLIC_AUTH_MODE` | demo login | `demo` switches on the invented demo users and calls no outside service. |
| `LIVEKIT_URL` | voice | The address a browser connects to for voice: `wss://voice.example.com` (`ws://` for a local server). Without it, the key or the secret, voice is off: the owner is not offered a voice channel and the voice routes answer 503. It is off without `E2EE_ENABLED=true` too, since a call takes its keys from the server's encrypted group. |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | voice | The key pair of the media server. The app signs the tokens people join a room with, its own calls to the server and checks the server's webhook with the secret. |
| `LIVEKIT_API_URL` | voice, optional | Where the app calls the media server's API when that is not the public address (`http://livekit:7880` on the same Docker network). Defaults to `LIVEKIT_URL` with `ws` turned into `http`. |
| `UPLOADS_DIR` | production | The folder the uploaded files are written to: `/data/uploads` in the container, a volume on the host. Without it (development, the tests) a folder under the system's temporary directory is used, and a production process says in its log that the files will be lost on a restart. A reverse proxy in front has to let a 25 MB request body through. |
| `SITE_OWNER_CLERK_IDS` | reports of direct messages and of the owners of servers | One Clerk user id (`user_…`), or several separated by commas, of the people who run the site and read the [reports no server's moderators can](architecture.md#roles-and-permissions-rbac). Without it nobody does. |
| `AUTH_DEMO_IN_PRODUCTION` | demo in production | Of no use any more: a production build holds no demo login (the cookie resolver, the `/demo` routes and the switcher are cut out of it), so a production process has no demo users whatever it is told. The kit still refuses `AUTH_MODE=demo` in production without it. |

### Changing the application key

1. Set `TWO_FACTOR_KEY` to a new key and `TWO_FACTOR_KEY_PREVIOUS` to the old one, and restart. Nobody is signed out, and authenticator apps and backup codes keep working. An authenticator secret is sealed again under the new key the next time a code from it is taken; the email addresses are sealed again by the server itself, three minutes after the start.
2. Keep the old key listed for at least seven days, the longest a cookie of the chat origin lasts.
3. Before removing it, count the authenticator apps that still need it. A sealed secret ends in the id of its key; this prints the id of the current one:

   ```sh
   node -p "Buffer.from(require('crypto').hkdfSync('sha256', Buffer.from(process.env.TWO_FACTOR_KEY, 'base64'), Buffer.alloc(0), 'thecord:2fa:key-id', 6)).toString('base64url')"
   ```

   ```sql
   SELECT count(*) FROM "TwoFactor" WHERE "confirmedAt" IS NOT NULL AND split_part("secret", '.', 5) <> '<id>';
   SELECT count(*) FROM "User" WHERE split_part("email", '.', 5) <> '<id>';   -- has to be 0: an address nobody can open stops its person's sign-in
   ```

4. Remove `TWO_FACTOR_KEY_PREVIOUS` and restart. The apps counted in step 3 stop working, and so do unused backup codes made before the change: only their hashes are kept, so they cannot be moved to the new key. Somebody who has nothing else (no passkey, no newer codes) cannot pass the second step after this, so leave the old key listed for as long as the count is not zero. The suspensions of deleted accounts that were kept before the change (`SuspensionAfterDeletion`) are not recognised after this either.

If the old key has leaked, whoever holds it can sign a proof for as long as it is listed. Leaving it out ends that at once, at the price described in step 4.

## Limits

### Rate limits and caps

One person cannot flood the app. Every number is a named constant in `src/lib/limits.ts`, the one file to change, and the limits that a person could use to harm others or the disk over hours (new conversations, profile pictures, exports, joins and what stays in the moderation log) are counted in the database (the table `RateCounter`, one row per person and kind of action, a fixed window: `src/lib/stored-limits.ts`), so a restart of the container does not give anyone a fresh count. The others count in the memory of the running process, like the live streams and presence: they are about speed over seconds, the app runs as one container, so there is no second process to disagree, and a restart that forgets them lets a person send a few messages sooner and nothing worse. A call past a rate answers 429 with `Retry-After` (whole seconds) and `{ "error", "retryAfter" }`; the error is the English text the pages translate like any other answer. A message refused for its speed alone is sent again by the device after that wait, twice at most (`postMessage` in `src/lib/e2ee/api.ts`). A cap on what exists answers 409 `{ "error" }`.

| Limit | Value | Constant |
| --- | --- | --- |
| What a device sends to an encrypted group: messages, edits, deletions, reactions, read markers and what a new server or channel sends by itself, together | 30 per 10 seconds per person | `MESSAGE_RATE` |
| Uploaded files (in channels and conversations together) | 10 per minute per person | `UPLOAD_RATE` |
| Typing signals | one per 3 seconds per member | `TYPING_INTERVAL_MS` (`src/lib/realtime/typing.ts`) |
| Open live streams to one server | 5 per person; the sixth closes the oldest, once | `MAX_STREAMS_PER_SERVER` |
| Open live streams in all | 20 per person; one more closes the oldest | `MAX_STREAMS_TOTAL` |
| Servers owned | 20 per person | `MAX_OWNED_SERVERS` |
| Channels in a server | 50 | `MAX_CHANNELS_PER_SERVER` |
| New conversations opened (reopening one already held is not counted) | 20 per hour per person, in the database | `CONVERSATION_RATE` |
| Profile pictures set | 10 per hour per person, in the database | `AVATAR_RATE` |
| Exports of the person's data | 5 per hour per person, in the database | `EXPORT_RATE` |
| Presses of an invite's join button (a wrong token counts) | 10 per 10 minutes per person, in the database | `JOIN_RATE` |
| What an owner or a moderator does that stays in the log: a new invite, a time-out and its end, a role, a ban lifted, a transfer, a restart of the encryption, all together | 120 an hour per person, in the database | `MODERATION_RATE` |
| Previews of an invite | 30 per minute per person, in memory | `PREVIEW_RATE` |

The encrypted groups have their own numbers, in `src/lib/e2ee-server/limits.ts`. These are the ones that stop a person wearing a group out, beside [who may commit](architecture.md#private-channels-as-groups):

| Limit | Value | Constant |
| --- | --- | --- |
| Live devices of one person (more from before are kept) | 5 | `MAX_LIVE_DEVICES` |
| Devices one person registers | 5 per 24 hours, in memory | `DEVICE_REGISTRATION_RATE` |
| Entries one person adds to their key log | 50 per 24 hours, in the database | `KEY_LOG_DAY_RATE` |
| Devices in one group | 250; a second or later device of a person only while a seat stays for everyone who has none | `MAX_GROUP_DEVICES` |

A person who types and reacts at a normal pace reaches none of them. A stream the server closes for a newer one is sent one last event, `stream.superseded`, first. The tab that held it keeps the messages it shows, makes no new stream and fetches nothing on a timer, so six tabs open to one server do not take streams from each other in turn. It connects again, and fetches the page, when the tab is shown (`visibilitychange`) or the person acts in it (opens a channel or jumps to a message); that then closes the oldest of the others once, and they wait the same way. The two caps are checked under a lock on the row they count against (the person's, the server's), so two creates at once cannot both pass.

### Storage limits

Every number is a named constant in `src/lib/attachments.ts`. The totals are sums over the `Attachment` rows, read from the database on every upload, so a file that goes gives its bytes back to every budget with nothing else to do. They are checked before the body is read, while it is read and just before the row is written ([how an upload works](architecture.md#uploaded-files-and-pictures)).

| Constant | Value | What it limits |
| -------- | ----- | -------------- |
| `MAX_FILE_BYTES` | 25 MB | One file. |
| `MAX_BYTES_PER_USER` | 250 MB | All the files one person has uploaded, sent or waiting, in channels and conversations together. At the budget the upload is answered 413 with `{ "error": "..." }`. |
| `MAX_BYTES_PER_SERVER` | 1 GB | All the files in the channels of one server, whoever uploaded them. At the budget the upload is answered 413 with `{ "error": "..." }`. A file in a conversation belongs to no server and counts only against its uploader and the total. |
| `MAX_BYTES_IN_ALL` | 2 GB | All files together, everybody's, in servers and conversations. At the total every upload is answered 507 with `{ "error": "..." }`. Messages and everything else go on working. |
| `MIN_FREE_DISK_BYTES` | 5 GB | The free space the disk under `UPLOADS_DIR` must keep. Below it every upload is answered 507 with `{ "error": "..." }` before a byte of the body is read, and so are encrypted messages, blobs and commits that add devices. Reading, removals and everything else go on working. If the disk cannot be asked, the write goes on and the log says so. |

Why these numbers. The service is designed for 100 members in a server. A server's 1 GB is 10 MB a member on average, about three phone photographs each. A person's 250 MB is ten files of the largest size, so a person who shares a lot is not stopped while the server still has room, and no one person fills a server (it takes four people at their limit). The person's budget also covers direct messages, which no server budget sees. Anybody can sign up, so neither budget bounds what strangers store between them; the total does. It is 2 GB because the disk is shared with the database, the backups and other sites, and it is twice a server's budget so that one server cannot take all of it. Its price is that eight accounts at their limit stop uploads for everybody until files are deleted, and messages are not touched by it. It is raised when the service has a disk of its own. The floor of 5 GB is two hundred files of the largest size, and keeps the host's disk, which the database, the logs and other sites share, from being filled to the last byte. The numbers are for one container on one volume; a separate volume for the files would take its own floor, and is not part of this.

The encrypted store has limits of its own, in `src/lib/e2ee-server/limits.ts` ([what happens at each](architecture.md#when-there-is-no-room)):

| Constant | Value | What it limits |
| -------- | ----- | -------------- |
| `STORED_BYTES_PER_DAY` | 256 MB | What one person stores in commits, welcomes, messages and key packages over the last 24 hours, by the hour. |
| `REMOVAL_BYTES_PER_DAY` | 64 MB | The same for commits that add nobody, counted apart. |
| `MAX_DATABASE_BYTES` | 5 GB | The size of the whole database (`pg_database_size`, asked at most once a minute) at which messages, blobs and commits that add devices are refused. |

Why these. A welcome carries the whole tree of the group and is stored once for each device it adds, so letting people in is the dearest thing anybody does in earnest. Filling a group to its 250 devices, one device to a commit, stored 85 MB when it was measured (39 MB of commits, 46 MB of welcomes), and 55 MB with ten devices to a commit. A welcome grows to 667 KB when every member's keys have been renewed, which would make the first about 125 MB. So an owner can fill the largest server, restart it and fill it again in one day. A removal measured 302 KB in that group, so 64 MB is more than two hundred of them. The size of a PostgreSQL database does not shrink when rows are deleted: a deleted row's room is used again, but a database that has reached the ceiling stays there until it is vacuumed in full (`VACUUM FULL`) or the ceiling is raised.

## Project structure

| Where | What |
| --- | --- |
| `src/app/(site-sv)`, `src/app/(site)/en` | The pages in Swedish (at the root) and English: two root layouts and a thin `page.tsx` per page |
| `src/app/api` | The HTTP routes ([the table](routes.md#http-routes)) |
| `src/proxy.ts` | Clerk's proxy, the page policy and the chat origin's rewrite; no database access |
| `src/site` | Addresses (`routes.ts`), the page frame (`AppShell.tsx`), the page contents (`pages/`), the browser storage list (`storage.ts`), metadata (`seo.ts`) |
| `src/components` | `chat` (workspace, lists, composer, search, viewer), `direct`, `notifications`, `safety`, `settings`, `server`, `invite`, `auth`, `e2ee`, and the header and footer |
| `src/chat-client` | The app the chat origin serves, built by `scripts/build-chat-client.mjs` |
| `src/lib` | The rules, one file each: `rbac.ts` and `channel-access.ts` (who may), `limits.ts` (how much), `validations/` (what input), `public-user.ts` (how a person is described to others), `realtime/` (the buses and the streams), `e2ee/` (the browser), `e2ee-server/`, `second-factor/`, `voice/` |
| `src/i18n` | The dictionary in both languages and the legal texts |
| `src/styles/theme.scss` | All styling |
| `prisma` | The schema ([data model](data-model.md)), the migrations and the demo seed |
| `scripts` | The build manifest and its signature ([build verification](build-verification.md)), and `generate-docs.mjs` |
| `.github/workflows` | `ci.yml`, `deploy.yml` (signs a build, then deploys it), `manifest.yml` (signs a served build, by hand), `reproduce.yml` (builds a commit twice), `outside-check.yml`, `scale.yml` (the large-group test, gates nothing) |
| `Dockerfile.deploy` | The production image |

`docs/routes.md` and `docs/data-model.md` are written from the code by `pnpm docs:generate`; CI runs `pnpm docs:check` and fails when they differ. A new route handler needs a doc comment whose first sentence says what it does, and a new table or column is described by the `//` comment above it in the schema.

## Testing

The tests are in `src/__tests__` and run with [Vitest](https://vitest.dev): `pnpm test`. The suite runs in CI and stops the deployment on a failure.

- **Routes** run over in-memory databases (`fake-*-db.ts`) that keep the database's own rules: unique keys, cascades and checks.
- **Every route is walked.** Some tests read `src/app/api` and fail when a new route is missing a rule: the terms and second-factor gates, the cross-origin guard (`same-origin.test.ts`) and the check of ids in the address (`path-ids-api.test.ts`).
- **The stylesheet** is compiled and read as rules (`compiled-css.ts`), for target and font sizes on a phone.
- **A real build** is made by the tests that check what production holds (no demo login, the chat origin's bytes).
- **The large-group tests.** `e2ee-scale-200.test.ts` is left out of `pnpm test`. `e2ee-scale-100.test.ts` counts the requests a message costs each open page: with 20 devices in `pnpm test`, with 100 under `pnpm run test:scale`, which runs both, in its own workflow.
- **The browser checks** in `e2e/` run with `node e2e/<name>.mjs`. They need a browser and `playwright-core`, neither of which is a dependency of the project: `PLAYWRIGHT_CORE=<folder with node_modules/playwright-core> CHROME_PATH=<chrome>`, and `SHOTS_DIR` saves screenshots. `e2e/e2ee-voice.mjs` makes an encrypted call on a throwaway LiveKit container of the version production runs, on loopback ports of its own; it also needs docker with that image, and `tcpdump` through `sudo -n`. `--dry` builds its page and runs its routes with neither a browser nor a container. `--bob=firefox` (or `webkit`) puts one of the people in that browser, with `BOB_PATH=<Playwright's Firefox or WebKit>` and `BOB_PLAYWRIGHT_CORE=<folder with the playwright-core that goes with it>`, and then also breaks the transform that encrypts what that person sends, to see that nothing leaves and that they are told.

## Design decisions

Authentication is Clerk's problem; authorisation is my code. Skipping my own OAuth flows, token refresh and session handling lets me spend the time on who may do what.

The app is a monolith: the API routes ship with the frontend, which keeps deployment simple and the moving parts few. Features are built in vertical slices, each through a branch and a pull request, so `main` can always be deployed.

Live updates are one-way Server-Sent Events over plain HTTP, and search is an index on the person's device, so neither adds a service or a dependency. The emoji list is in the code because the picker must work offline.

Zod is a choice for type safety as much as for validation: the schemas give the TypeScript types, so the browser and the server share one idea of valid data, and the compiler speaks up when a schema changes. TypeScript runs in strict mode.

All styling sits in one file (`src/styles/theme.scss`): design tokens, component patterns and utility classes, with no component modules. It was the fastest to build and to keep consistent; the price is encapsulation and a risk of name clashes at a larger scale. The palette (charcoal and mustard, cream by day) and the typefaces (Schibsted Grotesk and JetBrains Mono, in `src/fonts`) follow the portfolio's. JetBrains Mono is for what is compared or copied sign by sign (code, keys, the digits of an identity) and for nothing else: times, counts and labels are in the page's own type. Every page uses the same shapes (12 to 14px for buttons and rows, 18px for a panel that opens, 22 to 26px for a sheet or a card), the spacing tokens and one primary action per view, and the rules at the end of the file win over the earlier ones.

The permission matrix lives in code, not in a database table, so the logic is visible and versioned. Dynamic permissions would need a new design.
