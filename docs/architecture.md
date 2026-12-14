# Architecture

TheCord is one Next.js application that serves the pages and the API, stores its data in PostgreSQL through Prisma, and lets Clerk handle sign-in. This page describes how a request travels, what the database holds, who may do what, which layers protect the app, and how a change reaches production.

## Request path

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| C[Caddy]
  C --> N["Next.js monolith<br/>pages, API routes, proxy"]
  N -->|Prisma| P[(PostgreSQL)]
  N -->|session check| K[Clerk]
  B -.->|sign-in box| K
```

- **Browser.** Pages render on the server for the first load and React takes over in the browser. The chat view loads the server's channels and the latest messages of the channel on show once, then keeps both live from a Server-Sent Events stream (`GET /api/servers/[id]/stream`) fed by an in-process event bus (`src/lib/realtime/bus.ts`). The stream is one per server: it carries every channel's events, and the browser keeps the channel list and the messages of the channel it shows. Reactions ride it too: `reaction.added` and `reaction.removed` carry the message id, its channel, the emoji and the person as `{ id, name }`, and nothing else, so no email address leaves the server in them; the client applies them to the message by id and ignores them for messages it does not hold. One event on it is about a single person: `channel.read` (a member read a channel up to a time) is delivered by the stream route only to the connections of the member it names, with their id left out of the frame, so a second device clears and no other member ever receives it. The browser posts a read (`POST /api/servers/[id]/channels/[channelId]/read`) only while the channel is open, the tab is visible (`document.visibilityState`) and the list is scrolled to the newest message. Opening another channel keeps the connection and fetches that channel's page; a dropped connection reloads the page and carries on.
- **Direct messages.** A second stream, one per person (`GET /api/me/stream`), fed by a second in-process bus keyed by user id (`src/lib/realtime/direct.ts`: `publishToUsers` and `subscribeUser`). A message route publishes `dm.created`, `dm.updated` or `dm.deleted` to the two participants of the conversation once the database has saved the write, and the read route publishes `dm.read` to the reader alone. The events carry the author as `{ id, name }`, so no email address leaves the server in them. The header's `DirectProvider` (`src/components/direct`) holds the one connection for the page: it asks `GET /api/conversations/unread` when the stream opens and after a message, a read or a delete, and the messages page listens to the same connection for the list and the open conversation, fetching the page again each time the stream opens. The per-server stream and its bus are not touched, and the user stream does not count as presence.
- **Browser notifications.** The same user stream carries `mention.created`: after the message route has saved a new message and published it to the server, `announceMentions` (`src/lib/mentions-server.ts`) publishes one notice to each mentioned member, so it reaches them on any page and not only on the page of that server. The notice holds the server and channel names, the author as `{ id, name }` and the text as one plain line cut to 140 characters, and a failure in sending it is logged and never fails the message; an edit sends none. In the browser `NotificationBridge` (`src/components/notifications`, mounted in `AppShell` inside `DirectProvider`) listens to `dm.created` and `mention.created` and calls `new Notification` when the permission is granted and the tab is hidden. Which servers a person turned off is kept in the browser (`muted-servers`), not in the database, because the permission it belongs with is the browser's: the server publishes the notice either way and the browser decides.
- **Presence and typing.** Two more kinds of event on the same stream, both held in the process's memory next to the bus and never stored. `src/lib/realtime/presence.ts` keeps one entry per person with their open stream connections. A connection belongs to a tab (the stream's address carries `?tab=<id>`), and the tab tells the server through `POST /api/presence { tab, visible }` when `visibilitychange` fires. A person is **online** while a connection is open and a tab is visible, turns **idle** five minutes after every tab is hidden (the one timer the rule needs), returns to online as soon as a tab is visible, and goes **offline** five seconds after the last connection closes (the grace is what keeps a reload from flickering). Every change is published as `presence.changed { userId, state }` to each server the person belongs to; the state is read after the membership lookup and an unchanged state is skipped, so two quick changes cannot arrive out of order. A new stream connection first receives one `presence.changed` for every member of its server, offline ones included, so a reconnect starts from the truth. Typing is `POST /api/servers/[id]/channels/[channelId]/typing`: the caller must be a member who may post there (a guest of a read-only server gets 403), at most one call per three seconds per member (429 with `Retry-After`, counted in `typing-limit.ts`), and it publishes `typing { channelId, userId }`. The browser keeps each name for six seconds (`typing.ts`), drops it at once when that person's message arrives, and shows "Name is typing…", "Name and Name are typing…" or "Several people are typing…" under the composer. The events carry ids only, and the stream route is the only way to receive them, so they reach only the members of the server. Like the bus, presence knows the connections of this one instance; with more instances it moves with `publish` and `subscribe`.
- **Caddy.** The server's edge, in front of the app. It sets HSTS.
- **Next.js monolith.** Pages (`src/app`, with the content in `src/site/pages`), the REST API (`src/app/api`) and the Clerk proxy (`src/proxy.ts`) are built and run as one unit, in a container started from the standalone bundle (`output: "standalone"` in `next.config.ts`). The proxy runs on every path except Next's own assets and never touches the database.
- **Prisma and PostgreSQL.** All database access goes through Prisma against PostgreSQL 16. `DATABASE_URL` and `DIRECT_URL` point at the same instance.
- **Clerk.** Clerk handles sign-in and the session. `src/lib/auth.ts` maps the signed-in Clerk person to a row in the `User` table: the first sign-in creates the row or links an existing row with the same email address. Clerk is the only external service the app calls.

The shared module `@konrad-dahl/clerk-kit` wraps Clerk for this and other projects, and checks that a token was issued for the app's own origin (`AUTH_ALLOWED_ORIGINS`). With `AUTH_MODE=demo` and `NEXT_PUBLIC_AUTH_MODE=demo` the app uses invented demo users selected by the `demo_user` cookie, and calls no outside service.

## Languages and addresses

The language is part of the address: Swedish pages sit at the root and English pages under `/en`. A channel's address sits under its server's (`/servers/<id>/<channelId>` and `/en/servers/<id>/<channelId>`), and the server's own address opens its first channel. The direct messages have a slug of their own in each language: the list is `/meddelanden` and `/en/messages`, and a conversation sits under it (`/meddelanden/<id>` and `/en/messages/<id>`). A conversation id that is not the person's own answers the 404 page, the same as an id that does not exist. Every page address is defined in `src/site/routes.ts`, and every visible string is in `src/i18n/dictionary.ts`, where the Swedish part has the same shape as the English part.

## Data model

The schema is in [`prisma/schema.prisma`](../prisma/schema.prisma). The tables:

| Model | Holds | Notes |
| ----- | ----- | ----- |
| `User` | `id`, `clerkId`, `email`, `name`, `termsVersion`, `termsAcceptedAt`, `createdAt` | `clerkId` is stored in the column `azureId` (`@map("azureId")`), which keeps its first name so a deploy changes no table. `clerkId` and `email` are unique. `termsVersion` and `termsAcceptedAt` record which version of the terms the person accepted and when; both are null until they accept, existing accounts included. |
| `Server` | `id`, `name`, `inviteCode`, `isRestricted`, `ownerId`, `createdAt` | `inviteCode` is unique. When `isRestricted` is true, guests can read but not write. Deleting the owner deletes the server. |
| `Channel` | `id`, `name`, `position`, `serverId`, `createdAt` | A text channel of a server. `(serverId, name)` is unique. `position` orders the list: a move numbers it from 0 again, and a delete leaves a gap that changes nothing in the order. Every server has at least one channel, and a new server starts with `general`. Deleting the server deletes its channels. |
| `Member` | `id`, `role`, `userId`, `serverId`, `createdAt` | Joins a user to a server with a role: `OWNER`, `MODERATOR` or `GUEST` (default). Deleting the user or the server deletes the membership. |
| `Message` | `id`, `clientId`, `content`, `status`, `sentAt`, `sequence`, `memberId`, `serverId`, `channelId`, `replyToId`, `replyToDeleted`, `editedAt`, `searchVector`, `createdAt` | `clientId` is unique, which makes sending idempotent. Messages are ordered by `sentAt` and `sequence`, and `sequence` counts inside a channel (indexed with `channelId`). `memberId` is optional and set to null when the member goes away, which anonymises the message. Deleting the channel or the server deletes its messages. `replyToId` points at the message this one answers, always one of the same channel (the route checks it); the database sets it to null when the original is deleted, and the delete route sets `replyToDeleted` on those replies in the same transaction, since the null alone no longer says the message was a reply. `editedAt` is set by every PATCH and null for a message never edited. `searchVector` is a generated `tsvector` column the database computes from `content` (see Search below); no code writes it, and Prisma reads it only through raw SQL. |
| `Reaction` | `id`, `messageId`, `userId`, `emoji`, `createdAt` | One person's reaction to one message. `(messageId, userId, emoji)` is unique. `emoji` is exactly one Unicode emoji (a pictograph with an optional variation selector or skin tone, a ZWJ sequence of those, a flag or a keycap), checked in `src/lib/emoji.ts` and stored with the variation selector a text-default character needs, so one emoji is one reaction. A message holds at most 20 different emoji. Deleting the message or the person deletes the row. |
| `ChannelRead` | `id`, `memberId`, `channelId`, `lastReadAt`, `updatedAt` | How far a member has read a channel: the server-set `createdAt` of the newest message they have seen. `(memberId, channelId)` is unique. A message is unread for the member when its `createdAt` is after `lastReadAt` and someone else wrote it; a member with no row has read nothing older than their membership's `createdAt`, and a marker older than the membership counts as the membership's day. It only moves forward. Deleting the member or the channel deletes the row, and deleting the user deletes it through the member. |
| `Mention` | `messageId`, `userId` | A message that mentions a member of its server; `(messageId, userId)` is the key. The message text keeps the mention as the token `<@userId>`, and this row is what the unread counts read. The author's own token earns no row. Deleting the message or the user deletes the row. |
| `Conversation` | `id`, `userOneId`, `userTwoId`, `createdAt` | A conversation between exactly two people. The pair is stored in order (`userOneId` sorts before `userTwoId`; `src/lib/direct.ts` orders it and the database holds the rule as a `CHECK` in the `C` collation, which also rules out a conversation with oneself), and `(userOneId, userTwoId)` is unique, so two people have one conversation whoever opens it. A side is set to null when that account is deleted: the other person keeps the conversation, and the account deletion removes it, in the same transaction, once both sides are null. |
| `DirectMessage` | `id`, `clientId`, `content`, `sentAt`, `sequence`, `authorId`, `conversationId`, `editedAt`, `createdAt` | A message in a conversation, ordered like a channel's (`sentAt`, `sequence`, `id`). `clientId` is unique. `authorId` is set to null when the account is deleted, which anonymises the message ("Deleted user"). Deleting the conversation deletes its messages. |
| `ConversationRead` | `id`, `conversationId`, `userId`, `lastReadAt`, `updatedAt` | How far a participant has read a conversation: the server-set `createdAt` of the newest message they have seen. `(conversationId, userId)` is unique. A message is unread for the participant when its `createdAt` is after `lastReadAt` and someone else wrote it; a participant with no row has read nothing. It only moves forward. Deleting the conversation or the user deletes the row. |

Relations at a glance:

```
User 1 ── * Member * ── 1 Server
User 1 ── * Server        (as owner)
Server 1 ── * Channel 1 ── * Message
Member 1 ── * Message * ── 1 Server
Member 1 ── * ChannelRead * ── 1 Channel
Message 1 ── * Mention * ── 1 User
Message 1 ── * Reaction * ── 1 User
Message 1 ── * Message    (replyToId: a reply and the original it answers; SET NULL)
User 1 ── * Conversation * ── 1 User   (the ordered pair; a deleted account's side is SET NULL)
Conversation 1 ── * DirectMessage * ── 0..1 User   (the author; SET NULL)
Conversation 1 ── * ConversationRead * ── 1 User
```

Migrations are in `prisma/migrations` and are applied with `prisma migrate deploy`. The replies and reactions migration (`20261214180000_add_replies_reactions_and_edited_at`) adds `replyToId`, `replyToDeleted` and `editedAt` to `Message` and creates `Reaction` with its unique index and its cascading foreign keys; no existing row changes, because the new columns are null or false for every message already there. The terms migration (`20261214120000_add_terms_acceptance`) adds the two nullable columns to `User` and changes no existing row, so every account accepts once.

The search migration (`20261214210000_add_message_search`) adds `Message.searchVector` as `GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, regexp_replace("content", '<@[A-Za-z0-9_-]{1,64}>', ' ', 'g'))) STORED` and a GIN index on it. A stored generated column is written for every existing row when it is added, which rewrites the table once under a lock on it; the migration starts with `SET LOCAL lock_timeout = '5s'`, so when a long transaction holds the table it fails at once and does not queue in front of the chat's own writes, and the deploy (which runs migrations before the container swap) stops with the old container still serving; the migration is then run again. Nothing is dropped and no value changes. The schema carries the same expression in `@default(dbgenerated(...))`, so `prisma migrate diff` against the database shows no difference.

The direct messages migration (`20261215090000_add_direct_messages`) replaces the `Conversation` and `DirectMessage` tables the original schema created and nothing ever used. Its first statement is a `DO` block that raises an exception when either table holds a row; Prisma runs the file as one transaction, so the exception rolls everything back and the database stays as it was, with nothing dropped over data. Only then are the two tables dropped and created again, with `ConversationRead`, the ordered-pair `CHECK`, the unique pair and the foreign keys. It runs before the container swap like every migration, and a deploy where the guard fails stops there and leaves the running version up.

The read markers migration (`20261214150000_add_read_markers_and_mentions`) creates `ChannelRead` and `Mention` with their foreign keys (all cascading) and adds an index on `Message(channelId, createdAt)` for the unread query. Both tables start empty, so it changes no existing row, and it runs before the container swap like every migration.

The channels migration (`20261214090000_add_channels`) is written by hand, because Prisma cannot fill a new required column for rows that exist. It creates `Channel`, gives every existing server a channel named `general` at position 0, adds `Message.channelId` as an optional column, points every existing message at the `general` channel of its server, and only then makes the column required and adds its foreign key and its index. The steps run in the one transaction a multi-statement migration gets, so a failure anywhere leaves the database as it was and the deploy stops before the container is replaced.

## Search

`GET /api/servers/[id]/search` (members only; every member reads every channel, so the search covers all of the server's channels) is Postgres full-text search, with no extra service.

- **What is indexed.** `Message.searchVector`, the words of `content` in the `simple` configuration: lowercased, no stemming and no stop words, because a server mixes Swedish and English and a Swedish stemmer would damage English words and the other way round. å, ä and ö are letters to the parser. Mention tokens (`<@userId>`) are cut out in the column's expression, and the formatting markers are punctuation to the parser, so neither is ever matched.
- **The query.** `src/lib/search.ts` splits what was typed on whitespace. The last piece loses the characters that are neither letters nor digits at its ends and every quote and backslash, and becomes `'word':*` for `to_tsquery` (a prefix match, so hits arrive while the word is typed); the pieces before it go to `plainto_tsquery` as text. Every word has to be in the message. A query under two characters, or with no word in it, returns an empty page without touching the database.
- **The statement.** `src/lib/search-db.ts` selects the matching rows of the server (`serverId`, the match, and `from`, `channel`, `before`, `after` and the cursor when given) in a `MATERIALIZED` CTE, then sorts them newest first (`sentAt`, `sequence`, `id`, the order of the chat) and takes 26, one more than a page, to know whether there is a next one. Without the CTE the planner chooses to walk the server's messages newest first and filter each; with it, the GIN index answers. On a table of 40,000 messages in one server a rare word read 2,538 buffers that way and 57 through the index. Only the 26 rows get `ts_headline`. Dates are compared as UTC.
- **The author filter.** `from` is a user id, matched through the `Member` row of that person in this server. A message whose account is gone has `memberId` null and matches no author; it is listed with `member: null` and the chat shows it as Deleted user, so the search tells nothing the chat does not.
- **The hit.** The route loads the 25 messages with the same include as the messages route and maps them with `toPublicMessage`, so a hit has the public shape and no email address. The snippet comes from `ts_headline` with the match marked by two control characters (U+0001 and U+0002, taken out of the text first), and `toSnippetParts` turns it into `{ text, match }` parts. There is no markup anywhere in the answer; the page draws the parts as text, with a `<mark>` around the matched ones.
- **Paging.** The cursor is the position of the last hit (sent time, sequence, id) in base64url; the next page continues strictly after it. A cursor this server did not make answers 400.
- **Opening a hit.** `GET .../channels/[channelId]/messages?around=<messageId>` answers the window around that message (25 each side by default; `hasOlder` and `hasNewer` say whether more exists), oldest first. The workspace fetches it when the open channel's list does not hold the message, and on every reconnect while the hit is open, so the window survives a dropped connection. While `hasNewer` is true the stream's new messages for that channel are not added (they would sit across a gap) and nothing is posted as read; "Jump to the latest" fetches the newest page again. The list scrolls to the message and marks it for a moment, landing at once when it opened at the hit and scrolling when the hit was already in the list.
- **Events.** None. A search is a question the person asks by typing, so it is a request; the typing pause before it is sent is the only timer, and nothing checks again.

## Roles and permissions (RBAC)

There are three roles, set per server:

- **Owner** has full control of the server: edits and deletes it, promotes and demotes members, kicks anyone except themselves, deletes any message, and creates, renames, reorders and deletes channels.
- **Moderator** moderates: kicks guests, deletes messages from guests and from other moderators, and shares the server's invite link. Channels are read and written in, and left to the owner to manage.
- **Guest** has minimal access: writes in servers that are not restricted and deletes their own messages.

| Action | Owner | Moderator | Guest |
| ------ | :---: | :-------: | :---: |
| Write a message | Yes | Yes | Yes, unless the server is restricted |
| Delete own message | Yes | Yes | Yes |
| Delete a guest's message | Yes | Yes | No |
| Delete a moderator's message | Yes | Yes | No |
| Delete another owner's message | Yes | No | No |
| Kick a guest | Yes | Yes | No |
| Kick a moderator | Yes | No | No |
| Kick the owner or yourself | No | No | No |
| Copy the server's invite link | Yes | Yes | No |
| Edit server settings | Yes | No | No |
| Delete the server | Yes | No | No |
| Edit a message | Only its author | Only its author | Only its author |
| Reply to a message | Yes | Yes | Yes, unless the server is restricted |
| Add a reaction | Yes | Yes | Yes, unless the server is restricted |
| Take back a reaction | Own only | Own only | Own only, also in a restricted server |
| Create, rename or reorder channels | Yes | No | No |
| Delete a channel | Yes, unless it is the server's last one | No | No |

The rules live in `src/lib/rbac.ts` (`isServerOwner`, `canModerate`, `canPost`, `canKickMember`, `canDeleteMessage`, `canGenerateInvite`, `roleCanShareInvite`, `canEditServer`, `canDeleteServer`, `canCreateChannel`, `canRenameChannel`, `canReorderChannels`, `canDeleteChannel`, and the helper `getServerMember`), and the author-only edit rule in `src/lib/rbac-message-edit.ts`. Each function takes ids, checks the role in the database through Prisma, and returns a boolean. The matrix lives in code and is versioned with it; it is not a database table. The tests in `src/__tests__/rbac.test.ts` cover the rules with a mocked Prisma client.

A message is only reachable through its own channel: `canDeleteMessage` and `canEditMessage` refuse a message that sits in another channel than the route names. The channel delete route counts the server's channels again under a lock on the server's row, so two deletes at once cannot leave a server with none.

The invite code follows the same rule: `GET`, `PATCH` and `POST` on `/api/servers` leave the `inviteCode` key out of the response for a guest (`canGenerateInvite`), the server list gives a guest's row no code, and the chat page and the list show the copy button only to owners and moderators. Joining with a code is unchanged, so anyone with a link still joins as a guest.

Replying and reacting are posting: both go through `canPost`, the rule that decides who writes, so a guest of a server that is read only for guests is refused with 403 by `POST .../messages` (with a `replyToId`) and by `POST .../reactions`. Taking a reaction back (`DELETE .../reactions/[emoji]`) asks only for membership and removes only the caller's own row, so nobody can remove another person's reaction and a guest can always remove their own. A reply has to point at a message of the same channel; any other id answers 400.

The API routes call these functions before they act, so the server refuses an action the role lacks permission for even when the interface offers the button (the "Show blocked actions" switch in the chat shows exactly that).

## Security layers

No single mechanism carries the security. The layers:

1. **Sign-in.** Clerk handles sign-in and the session. A token is accepted only when it was issued for the app's own origin. A production process stops at start when the Clerk secret or `AUTH_ALLOWED_ORIGINS` is missing (`src/instrumentation.ts`), and demo mode in production needs `AUTH_DEMO_IN_PRODUCTION=yes`.
2. **Input validation.** Zod schemas in `src/lib/validations` check every API input on the server, and the same schemas give immediate feedback in the browser.
3. **SQL injection.** Prisma sends parameters separately from the query text.
4. **Cross-site scripting.** React escapes what it renders, so a posted `<script>` shows as text. Message formatting keeps that: `src/lib/format.ts` parses the text into a tree of plain data (text, bold, italic, code, link, mention) and `MessageText` builds React elements from it, so no text is inserted as markup and `dangerouslySetInnerHTML` is not used anywhere. A link is made only from an address that parses as `http:` or `https:` (`javascript:` and `data:` addresses stay text) and opens in a new tab with `rel="noopener noreferrer nofollow"`; the contents of code are kept as written.
5. **Browser hardening.** `next.config.ts` sets `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin` on every response. Caddy sets HSTS.
6. **Terms gate.** A person who has not accepted the current terms version (`TERMS_VERSION` in `src/lib/terms.ts`) gets 403 `{ "error": "terms_required" }` from every API route that acts for them, the server stream included. The check is `getAcceptedUser` in `src/lib/auth.ts`, which the routes read the person through; the acceptance route (`POST /api/user/terms`), `GET /api/user/export`, `DELETE /api/user/delete` and `GET /api/health` stay open, and a test fails when a route is neither gated nor on that list. The pages show an acceptance screen in place of the app. The check reads the user row, so it sits next to the sign-in and the proxy stays free of database access.
7. **Authorisation.** The RBAC functions above, checked on the server. A direct conversation has no roles: its rule is that only its two participants may read it (`findConversationFor` in `src/lib/direct.ts`, 404 for anyone else), that opening one and sending in one need a server the two share at that moment (`sharesServer`, 403 otherwise), and that only an author edits or deletes a message of their own.
8. **Container.** It runs as the user `node` with a read-only filesystem, all Linux capabilities dropped, and limits of 1 CPU and 512 MB of memory. The runtime image has no npm.
9. **Network.** Every application has its own Docker network. Outgoing traffic is blocked except to Cloudflare's address ranges, where Clerk is reached, and the server's other services are closed to the container.
10. **Supply chain.** The image build runs `pnpm audit --prod --audit-level high`, so a dependency tree with a known severe vulnerability does not become an image. Dependabot keeps the pinned GitHub Actions current.

Personal data is limited to `email`, `clerkId`, `name`, the version of the terms accepted with the time of acceptance (`termsVersion`, `termsAcceptedAt`, kept as proof of acceptance), the read markers (`ChannelRead`, kept to show what is new), the mention rows, the reactions (`Reaction`: the emoji, the message and the time, with a link to the person), the link from a reply to its original, and the direct messages (`DirectMessage`, stored like other messages, with the conversation and a read marker per participant). No IP addresses, location data or device fingerprints are stored. `GET /api/user/export` returns a user's data as JSON, with the terms version and the time of acceptance, the name of the channel each message was written in, the read markers (channel name and `lastReadAt`) the mentions of the person (where and when), the person's reactions (emoji, message id and time) and, for each of their messages, its id, `replyToId` and `editedAt`, and `directMessages`: the person's own direct messages with the conversation id and the other participant's display name, never the other person's text. `DELETE /api/user/delete` removes the person at Clerk first and stops if that fails, so no half-deleted account remains; it then anonymises the person's messages and deletes the account, with the user's servers and memberships going through cascade deletes; the read markers go with the memberships, and the mentions and the reactions with the user; the person's direct messages stay in the other person's conversation as Deleted user, their side of each conversation and their read markers go, and a conversation with both sides gone is deleted with its messages. A reply whose original is deleted keeps its text, loses the link and reads "Original message deleted".

`GET /api/health` reports the authentication mode and whether Clerk is reachable with the key pair (200 or 503).

## Deploy flow

1. **Pull request.** A change goes through a branch and a pull request into `main`. [`ci.yml`](../.github/workflows/ci.yml) runs on every push and pull request to `main`: it installs with a frozen lockfile, generates the Prisma client, then runs lint and the tests.
2. **Deploy workflow.** When CI finishes green on `main`, [`deploy.yml`](../.github/workflows/deploy.yml) starts (a `workflow_run` on CI). It connects to the server over SSH with a key that is restricted to a single forced command. The command the workflow sends is ignored: the server runs its own fixed deploy script for this project, and the key can deploy this project and nothing else. The output streams back, so a failed deployment fails the job.
3. **Migrations.** The script first applies the database migrations (`prisma migrate deploy`).
4. **Image build.** It builds the image from `Dockerfile.deploy`. A first stage installs with a frozen lockfile, runs `pnpm audit --prod --audit-level high`, generates the Prisma client and runs `pnpm build`. A second stage copies the standalone bundle into a slim Node 22 image.
5. **Container swap.** It replaces the running container with the new one.

If the migrations or the build fail, the deployment stops before the container is replaced, and the running version stays up.
