# Changelog

All notable changes to TheCord are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Online, idle and typing. The member list shows a dot per member (online, idle, offline) and lists the people who are online above the others inside each role, and a line under the message box says who is typing in the open channel ("Anna is typing…", "Anna and Bo are typing…", "Several people are typing…"). Presence lives in memory next to the bus (`src/lib/realtime/presence.ts`) and typing is a signal, so nothing about either is stored. A person is online while a stream connection is open and a tab is visible, idle five minutes after every tab is hidden, and offline five seconds after the last connection closes.
- `presence.changed { userId, state }` goes to every server the person belongs to, `typing { channelId, userId }` to the server it was sent in, and a new stream connection first receives the presence of its server's members. The events hold ids and the state only, no name and no email address.
- `POST /api/servers/[id]/channels/[channelId]/typing` (members who may post there, one call per three seconds per member, 429 with `Retry-After` after that) and `POST /api/presence { tab, visible }`, with which a tab says it was hidden or shown. The stream's address takes `?tab=<id>`.
- The privacy policy in both languages and the README say that while you are connected the members of your servers see whether you are online and when you are typing, and that none of it is stored.
- Swedish and English strings for the dots and the typing line. 63 tests in a new area (the state machine, who receives presence and typing, the rate limit, a guest in a read-only server, the line's three forms and its expiry, the policy and the README), which bring the suite to 880.
- Replies. A message can answer another message of the same channel (`replyToId` on `POST .../messages`; any other id answers 400). It shows a one-line quote above it, with the original's author and the start of its text, and a click on the quote scrolls to the original and marks it for a moment, loading older messages until it is there. When the original is deleted the reply stays, loses the link (the database sets `replyToId` to null) and reads "Original message deleted" (`replyToDeleted`, set in the same transaction by the delete route). Reply is on a message's hover menu, R replies to the message in focus, the arrow keys move between messages and Escape cancels.
- Reactions. `Reaction` (message, person, emoji, time), unique per message, person and emoji and removed with the message and with the account. `POST .../messages/[messageId]/reactions` adds one, `DELETE .../reactions/[emoji]` takes one's own back, and `reaction.added` and `reaction.removed` reach every open client with the person as `{ id, name }`. The emoji must be exactly one Unicode emoji (ZWJ sequences, skin tones, flags and keycaps accepted; a word, two emoji or HTML refused with 400), and a message holds at most 20 different ones. A chip per emoji shows its count, is marked when you reacted, toggles on click and lists who reacted on hover and focus. The picker has the common emoji, groups and a search in English and Swedish, runs offline and adds no dependency.
- Who may: replying and reacting are posting, so a guest of a server that is read only for guests is refused both with 403. Taking back one's own reaction needs only membership.
- Formatting. **Bold**, *italic*, `inline code`, fenced code blocks and http(s) links, from a small parser that builds a tree and React elements from it. Raw HTML shows as text, a `javascript:` or `data:` address stays text, links open in a new tab with `rel="noopener noreferrer nofollow"`, code keeps its contents as written, and mention tokens work inside bold and italic.
- The edited mark. `Message.editedAt` is set by PATCH; an edited message shows (edited) with the time on hover.
- The data export carries the person's reactions (emoji, message id and time) and, for each message, its id, `replyToId` and `editedAt`; deleting the account removes the reactions through the cascade. The privacy policy in both languages names them. The migration `20261214180000_add_replies_reactions_and_edited_at` adds the columns and the table and changes no existing row.
- Swedish and English strings for all of it. 214 tests for replies, reactions and formatting (205 in a new area and 9 more in the terms gate and the real-time hook), which bring the suite to 817.
- Unread messages and mentions. The server keeps how far each member has read each channel (`ChannelRead`, one row per member and channel, moved forward only by `POST /api/servers/[id]/channels/[channelId]/read`), and a message is unread for a member when its server-set `createdAt` is after that marker and someone else wrote it. A member who has read nothing in a channel has read nothing older than their membership, so joining never shows a server's history as unread. `GET /api/servers/[id]/unread` gives each channel `{ unread, mentions }`, and the server list gets each server's dot and mention total with the page. A channel with unread messages shows its name in full colour with a dot, mentions show as a mustard count, the browser tab carries the total as `(3) TheCord`, and both clear when the channel is read: open, in a visible tab and scrolled to the newest message. A read is published as `channel.read` to the same member's connections only, so a second device clears at once and no other member receives it.
- Mentions. Typing @ in the message box opens the server's members (arrows to move, Enter or Tab to pick, Escape to close). The box shows @Name and the message keeps a `<@userId>` token, which the server accepts only for a member of the server (other tokens stay plain text), stores as a `Mention` row and every reader shows as @Name from the member list, with @Deleted user for someone who is gone. The migration `20261214150000_add_read_markers_and_mentions` adds the two tables and changes no existing row.
- 101 tests for unread and mentions (93 new, 8 more in the terms gate for the two routes), which bring the suite to 603.
- Consent on signing up: every account accepts the terms and the privacy policy and confirms it is at least 13 years old before it can use TheCord. The version (`TERMS_VERSION`, 2026-12-14) and the time are stored on the user (`termsVersion`, `termsAcceptedAt`), `POST /api/user/terms` records them, and until then every API route that acts for the person, the live stream included, answers 403 `terms_required`. Export, deletion and the health check stay open. The pages show one acceptance screen in place of the servers, a channel, the settings and an invite, with the two data tools and a sign-out on it, and an invite link still joins the person after they accept. Accounts from before the gate accept once, and a new version asks everyone again. Two demo users show the screen: Eun (an older version) and Frida (none). The data export carries the two fields, and the privacy policy and the README name them.
- 120 tests for the gate, which bring the suite to 488.
- Text channels: a server holds channels, shown as `# name` in a column left of the chat with the server's name on top. The owner adds, renames, reorders and deletes channels (the last one stays), every client sees the change live, and Alt + Up and Alt + Down move between channels. A channel has its own address in both languages (`/servers/<id>/<channelId>`, `/en/servers/<id>/<channelId>`), and a server's own address opens its first channel. Messages live in a channel and the API serves them under `/api/servers/[id]/channels/[channelId]/messages`; the data export names each message's channel.
- Community guidelines (`/riktlinjer`, `/en/guidelines`), a page on how to report a problem (`/rapportera`, `/en/report`) and an accessibility statement (`/tillganglighet`, `/en/accessibility`) in Swedish and English, linked from the footer row, with sitemap entries and hreflang alternates.
- A privacy policy (`/integritet`, `/en/privacy`) and terms of use (`/villkor`, `/en/terms`) in Swedish and English, linked from a new footer row and from the sign-in on the start page.
- Live chat: new, edited and deleted messages reach everyone in the server within a fraction of a second over Server-Sent Events, and the chat no longer asks the server every two seconds. A dropped connection reconnects by itself and fills any gap.
- A test that fails when the code sets a cookie or browser storage key that is not on the allowlist in `src/site/storage.ts`, and when the privacy policy's Cookies section stops matching it.

### Changed

- Existing messages move into a channel named `general`, which every existing server gets in the same migration, and a new server starts with one.
- The README is in English and written for someone new to the project: screenshots, the features, a quick start with the demo login, self-hosting steps with every environment variable, and the test areas with their counts. CONTRIBUTING.md points to its quick start.

### Security

- The data export carries the person's read markers (channel name and `lastReadAt`) and the mentions of them (where and when), and account deletion removes both through cascade deletes. The privacy policy in both languages and the README name the read markers among the stored data, with the reason: to show what is new.
- Only owners and moderators see and share a server's invite link. The server routes leave `inviteCode` out of the response for a guest, a guest's row in the server list carries no code, and the Copy invite link button shows only to owners and moderators. Joining with a link works as before and gives the Guest role.
- Members no longer receive each other's email addresses. Every response and page that describes another person carries only their id and display name; a person's email reaches only their own settings and their own data export.

## [1.0.0] - 2026-12-14

The first tagged release: TheCord as it runs in production at [thecord.konradsystems.se](https://thecord.konradsystems.se).

### Added

- Servers: create a server, choose who may write in it (everyone, or only the owner and moderators), and open it straight away.
- Roles: owner, moderator and guest, with rules for who may kick members, delete messages, edit or delete a server and create invites. An optional "Show blocked actions" switch shows the buttons a role lacks permission for, and the server refuses them.
- Invites: every server has a shareable invite link. Paste a link or a code to join as a guest; links work in Swedish and English.
- Chat: a two-column view with messages and the member list, names coloured by role, inline editing of your own messages and loading of older messages in pages.
- Servers page as the home of a signed-in person, listing the servers with the latest message first, with a first-run view for someone who is in no server yet.
- GDPR tools in the settings: export your data as a JSON file, and delete your account. Deleting removes you at Clerk first, anonymises your messages as "Deleted user" and removes your servers, memberships and personal data.
- Sign-in with Google through Clerk, with the Swedish sign-in box completed where Clerk's own Swedish text falls short.
- Swedish and English interface, with the language in the address (Swedish at the root, English under `/en`), a language switch in the header, hreflang links and a sitemap.
- A demo login for trying and developing the app without any Clerk keys, with a switcher between seven invented users.
- A favicon and app icons drawn from the header's T and mustard dot.
- A health endpoint, `GET /api/health`, that reports the sign-in mode and whether Clerk can be reached.
- Self-hosting on a Linux server behind Caddy, after earlier homes on Azure Static Web Apps and Vercel.
- Continuous integration that runs lint and tests on every push and pull request to `main`. A green run on `main` deploys automatically: database migrations first, then an image build that stops on a known high-severity dependency vulnerability, then the container swap.

### Security

- Input is validated with Zod on the client and on the server.
- Security headers on every response: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and a strict `Referrer-Policy`.
- A token is accepted only when it was issued for this app's own origin.
- The container runs as an unprivileged user with a read-only filesystem, no Linux capabilities and limits on CPU and memory.

[Unreleased]: https://github.com/konrad-dahl/TheCord/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/konrad-dahl/TheCord/releases/tag/v1.0.0
