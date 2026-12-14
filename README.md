# TheCord

[![CI](https://github.com/konrad-dahl/TheCord/actions/workflows/ci.yml/badge.svg)](https://github.com/konrad-dahl/TheCord/actions/workflows/ci.yml)
[![Deploy](https://github.com/konrad-dahl/TheCord/actions/workflows/deploy.yml/badge.svg)](https://github.com/konrad-dahl/TheCord/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-e0a106.svg)](LICENSE)

TheCord is a chat platform for closed groups: create a server, share its invite link and talk in real time. Owners, moderators and guests each get exactly the permissions their role carries, and the server enforces every one of them.

**Live:** [thecord.konradsystems.se](https://thecord.konradsystems.se) · **Source:** [github.com/konrad-dahl/TheCord](https://github.com/konrad-dahl/TheCord) · Swedish and English · MIT licensed

<p align="center">
  <img src="docs/images/chat.png" alt="A server's chat on desktop: messages on the left, the member list grouped by role on the right" width="72%">
  &nbsp;
  <img src="docs/images/chat-phone.png" alt="The same chat on a phone" width="22%">
</p>

<table>
  <tr>
    <td><img src="docs/images/servers.png" alt="The server list with the latest message in each server"></td>
    <td><img src="docs/images/landing.png" alt="The start page with the role table"></td>
  </tr>
</table>

## Features

- **Servers for closed groups.** Create a server, choose whether guests may write or only read, and bring people in with its invite link or code.
- **Three roles.** Owner, Moderator and Guest, with a permission matrix checked on the server for every action ([the full matrix](docs/architecture.md#roles-and-permissions-rbac)).
- **Text channels.** A server holds channels, listed as `# name` beside the chat. The owner adds, renames, reorders and deletes them, everyone with the server open sees the change at once, and Alt + Up and Alt + Down move between channels. Every channel has its own address.
- **Live chat.** New, edited and deleted messages reach everyone in the server within a second over Server-Sent Events. A dropped connection reconnects by itself and misses nothing.
- **Unread messages and mentions.** A channel with unread messages shows its name in full colour with a dot, and a mention of you adds a mustard count. The server list shows a dot per server and the mentions in it, and the browser tab carries the total, as in `(3) TheCord`. Typing @ in the message box opens the server's members (arrows to move, Enter or Tab to pick, Escape to close). What you have read is kept on the server per channel, so it survives a reload and clears on your other devices at once.
- **Online, idle and typing.** The member list shows a dot per member (online, idle or offline) and puts the people who are online above the others inside each role. Under the message box a line says who is typing in the channel: "Anna is typing…", "Anna and Bo are typing…" or "Several people are typing…". Both ride the live stream, both are kept in memory only, and both stop when a tab closes.
- **Replies, reactions and formatting.** A reply shows a one-line quote of the message it answers (the author's name and the start of its text); clicking the quote scrolls to the original, loading older messages until it is there, and a deleted original reads "Original message deleted". Any message takes emoji reactions: a chip per emoji with its count, marked when you used it, toggled with a click and listing who reacted on hover and focus, with a picker (common emoji, search in English and Swedish) that works offline. Messages render **bold**, *italic*, `inline code`, code blocks and http(s) links, and an edited message shows (edited) with the time on hover. Replying and reacting are posting, so a guest of a server that is read only for guests can do neither.
- **Member management.** Owners promote guests to moderators and remove members; moderators remove guests.
- **Try the rules yourself.** The "Show blocked actions" switch shows the buttons your role lacks, and the server refuses them.
- **Swedish and English.** Every page has one address per language and a language switch in the header.
- **Consent on record.** Every account accepts the terms and the privacy policy once and confirms it is at least 13 years old. The version and the time are stored on the user row, the server answers 403 `terms_required` to everything else until then, and a new version of the terms asks everyone again.
- **Your data is yours.** Export everything as JSON or delete your account from Settings. Other members never see your email address.
- **Sign in with Google** through Clerk, or run locally with a demo login of seven invented users.
- **Privacy policy, terms, community guidelines, a report page and an accessibility statement** in both languages. TheCord sets no cookies for statistics, analytics or advertising, so there is no cookie banner.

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
psql "$DATABASE_URL" -f prisma/preview-seed.sql # invented users, servers, channels and messages
pnpm dev
```

Open <http://localhost:3000>. The switcher in the header picks one of the seven demo users (`dev`, `alice`, `bob`, `carla`, `dmitri`, `eun`, `frida`) or "Signed out", through the `demo_user` cookie. Five of them have accepted the current terms (`TERMS_VERSION`, 2026-12-14). Eun accepted an older version (2026-12-01) and Frida has accepted nothing, so picking either shows the acceptance screen in place of the app; after Frida accepts she sees the first-time view, because she is in no server. The others have servers in different roles, which makes the role rules easy to try; "Signed out" shows the start page. A name that is not in the list (a new `demo_user` cookie value) creates a user who has accepted nothing. Every row in the seed is made up.

To sign in for real during development, leave the two demo variables unset and set your own Clerk development keys: `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and `AUTH_ALLOWED_ORIGINS` (for example `http://localhost:3000`). [CONTRIBUTING.md](CONTRIBUTING.md) has the checks a change must pass.

## Self-hosting

TheCord runs as one container next to a PostgreSQL database, behind a reverse proxy that terminates TLS. This is how it runs in production.

1. **Create a database** in PostgreSQL 16 and a user that owns it.
2. **Create a Clerk application** with Google sign-in and copy its publishable and secret keys.
3. **Build the image** from `Dockerfile.deploy`. The publishable key is built into the browser bundle, so it goes in as a build argument. The build runs `pnpm audit --prod --audit-level high` and stops when a production dependency has a known high-severity vulnerability.

   ```bash
   docker build -f Dockerfile.deploy \
     --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="pk_live_..." \
     --build-arg DATABASE_URL="$DATABASE_URL" \
     --build-arg DIRECT_URL="$DATABASE_URL" \
     -t thecord .
   ```

4. **Apply the migrations** from a checkout of the same commit. The runtime image carries only the app.

   ```bash
   pnpm install --frozen-lockfile
   DATABASE_URL="..." DIRECT_URL="..." pnpm exec prisma migrate deploy
   ```

5. **Run the container.** These are the flags production uses: an unprivileged user, a read-only filesystem with two small writable `tmpfs` mounts, no Linux capabilities, and limits of 1 CPU and 512 MB.

   ```bash
   docker run -d --name thecord --restart unless-stopped -p 127.0.0.1:3000:3000 \
     --user node --read-only \
     --tmpfs /tmp:rw,noexec,nosuid,size=32m \
     --tmpfs /app/.next/cache:rw,noexec,nosuid,size=128m \
     --cap-drop ALL --security-opt no-new-privileges \
     --cpus 1.0 --memory 512m --memory-swap 512m --pids-limit 128 \
     -e DATABASE_URL="..." -e DIRECT_URL="..." \
     -e NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="pk_live_..." \
     -e CLERK_SECRET_KEY="sk_live_..." \
     -e AUTH_ALLOWED_ORIGINS="https://chat.example.com" \
     thecord
   ```

6. **Put a reverse proxy in front** that terminates TLS and sets HSTS (production uses Caddy). The message stream sends `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, so common proxies pass events through unbuffered.
7. **Check it:** `GET /api/health` answers 200 when sign-in works, with the authentication mode and whether Clerk is reachable with the key pair, and 503 when it does not.

Run one instance. The real-time event bus lives in the process's memory, so it reaches the clients connected to that process (see [Design decisions](#design-decisions) for the change that allows several).

| Variable | When | What it holds |
| -------- | ---- | ------------- |
| `DATABASE_URL` | always | The PostgreSQL connection string. |
| `DIRECT_URL` | always | The same value as `DATABASE_URL`. |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk sign-in, at build and at run | Clerk's publishable key. |
| `CLERK_SECRET_KEY` | Clerk sign-in | Clerk's secret key. A production process stops at start without it. |
| `AUTH_ALLOWED_ORIGINS` | production | Comma-separated origins a session token must be issued for, so a token from another app is refused. A production process stops at start without it. |
| `AUTH_MODE`, `NEXT_PUBLIC_AUTH_MODE` | demo login | `demo` switches on the invented demo users and calls no outside service. |
| `AUTH_DEMO_IN_PRODUCTION` | demo in production | `yes` lets a production process run the demo login; without it a production process refuses demo mode. |

## How it works

[docs/architecture.md](docs/architecture.md) covers the request path, the data model, the full role matrix, every security layer and the deploy flow. The essentials:

**One application.** Next.js 16 with the App Router and React 19 serves both the pages and the REST API (`src/app/api`), built and run as one unit. Pages render on the server for the first load and React takes over in the browser; routing follows the file system in `src/app`. All database access goes through Prisma to PostgreSQL. TypeScript runs in strict mode throughout, Prisma generates types from the schema, and Zod schemas check every input at run time and give the TypeScript types, so the browser and the server share one contract.

**Sign-in.** Clerk handles sign-in (Google) and the session through the shared module `@konrad-dahl/clerk-kit`, which also checks that a token was issued for the app's own origin (`AUTH_ALLOWED_ORIGINS`). `src/proxy.ts` runs Clerk's proxy and never touches the database. `src/lib/auth.ts` links the Clerk person to a row in the `User` table: the first sign-in creates the row, or links an existing row with the same email address. A row that already belongs to another Clerk person is linked to the new one only when Clerk answers that the old person no longer exists; otherwise the sign-in is refused, and the start page says so and offers to sign out. The pages never send a refused sign-in back to Clerk, which would otherwise send it straight back in a loop. The column behind `clerkId` is called `azureId` in the database; it kept its first name so a deploy changes no table.

**Terms acceptance.** `src/lib/terms.ts` holds one constant, `TERMS_VERSION` (`"2026-12-14"`), the date the terms and the privacy policy show as their effective date. The `User` row has `termsVersion` and `termsAcceptedAt`, both null until the person accepts, which includes every account that existed before the gate. `POST /api/user/terms` takes `{ version, terms: true, age: true }`: both ticks are required (400 otherwise), the version has to be the current one (409 otherwise), and the age tick confirms at least 13 years, the age the terms set. On the server the gate is `getAcceptedUser` in `src/lib/auth.ts`, which every API route that acts for a person reads the person through: while `termsVersion` differs from `TERMS_VERSION` the answer is 403 `{ "error": "terms_required" }`, the live stream included. Four routes stay open: the acceptance route itself, `GET /api/user/export`, `DELETE /api/user/delete` and `GET /api/health`. A test lists the routes under `src/app/api` and fails when one is neither gated nor on that short list. In the pages, a signed-in person who has not accepted sees one acceptance screen (`src/site/pages/TermsGate.tsx`) in place of `/servers`, a channel, `/settings` and `/invite/<code>`, with the two ticks, the accept button, a sign-out and the two data tools; accepting renders the same address again, so an invite link still joins the person. The public pages stay open. Changing the date of the terms in the dictionary and `TERMS_VERSION` together asks every account again, and a test fails when the two differ. `src/proxy.ts` has no part in it and keeps its no-database rule.

**Who sees what.** A signed-in person is already in: `/` and `/en` take them to the server list (`/servers`, `/en/servers`), and the header logo points there. The presentation of TheCord (what it is, who may do what) is for visitors who are signed out; signed-in people find it as About TheCord (`/om`, `/en/about`) in the footer. The footer also links the privacy policy, the terms of use, the community guidelines, the page for reporting a problem and the accessibility statement (see [Guidelines, reporting and accessibility](#guidelines-reporting-and-accessibility)).

**Languages.** The interface is in Swedish and English, set up like the portfolio site. The language is part of the address: Swedish pages sit at the root (`/`, `/om`, `/integritet`, `/villkor`, `/riktlinjer`, `/rapportera`, `/tillganglighet`, `/servers`, `/servers/<id>/<channel>`, `/settings`, `/invite/<code>`) and English pages under `/en` (`/en`, `/en/about`, `/en/privacy`, `/en/terms`, `/en/guidelines`, `/en/report`, `/en/accessibility`, `/en/servers`, `/en/servers/<id>/<channel>`, `/en/settings`, `/en/invite/<code>`). Six pages have different addresses in the two languages: About (`/om` and `/en/about`), the privacy policy (`/integritet` and `/en/privacy`), the terms (`/villkor` and `/en/terms`), the guidelines (`/riktlinjer` and `/en/guidelines`), the report page (`/rapportera` and `/en/report`) and the accessibility statement (`/tillganglighet` and `/en/accessibility`). Every page has one address per language and none redirects to the other. The server reads no language from cookies or headers: an address gets its own language. The Swedish addresses are the ones that always existed, so shared invite links and bookmarks keep working (an old English bookmark on `/servers` now opens the Swedish page).

Every page address is defined in `src/site/routes.ts`, with `routes`, `pathTo` (builds an address, also for `/servers/<id>`, `/servers/<id>/<channel>` and `/invite/<code>`), `langOf` and `otherLang`. The strings live in the typed dictionary `src/i18n/dictionary.ts`, where the Swedish part must have the same shape as the English part. Client components read the language from `I18nProvider`, which each language's root layout gives a fixed value; server components get `lang` from the page. The language switch in the header (SV or EN) is a plain link to the same page in the other language. Public pages (the start page, the privacy policy, the terms, the guidelines, the report page and the accessibility statement) carry a canonical address, `hreflang` links to both languages (`en-GB`, `sv-SE`, and `x-default` pointing at Swedish) and entries in `/sitemap.xml`; the pages behind sign-in are `noindex`. The About page repeats the start page's text, names the start page as its canonical address and stays out of the sitemap. An address that does not exist shows a bilingual 404 page (English first, Swedish below). Error messages from the server and from Zod schemas come in English and show in Swedish where the dictionary has them. Clerk's sign-in box and account menu get their language from `ClerkProvider` (`@clerk/localizations`, `svSE` on the Swedish pages, through the kit's `withSwedishGaps`, which fills the strings Clerk's Swedish package leaves in English).

**Styling.** One global SCSS file (`src/styles/theme.scss`) holds the design tokens, component patterns and utility classes; there are no component-level CSS files. The palette (charcoal background, mustard accent) and the typefaces (Schibsted Grotesk and JetBrains Mono, both in `src/fonts`) follow the portfolio's.

### Project structure

Backend:

- **`src/app/api/servers`**: server management (POST, GET, PATCH, DELETE).
- **`src/app/api/servers/[id]/members`**: member management (list, change role, kick).
- **`src/app/api/servers/[id]/channels`**: a server's channels (GET, POST), and PATCH (name, position) and DELETE on `[channelId]`. Only the owner writes, and the last channel of a server cannot be deleted.
- **`src/app/api/servers/[id]/channels/[channelId]/messages`**: the messages of one channel with cursor-based pagination (GET, POST, and PATCH and DELETE on `[messageId]`). A message carries its `replyTo` quote, its `reactions` (one group per emoji with the people behind it) and `editedAt`. POST takes an optional `replyToId`, which has to be a message of the same channel (400 otherwise); PATCH sets `editedAt`; DELETE marks the replies of the message (`replyToDeleted`) in the same transaction in which the database sets their `replyToId` to null. Every write, here and in the channel routes, publishes an event once the database has saved it.
- **`src/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions`**: POST `{ emoji }` adds the caller's reaction (201; 200 when it was already there) and DELETE on `[emoji]` takes the caller's own back (always the caller's own, and it asks only for membership). Adding is posting, so it answers 403 to a guest of a server that is read only for guests; the emoji has to be exactly one Unicode emoji (400 otherwise), and a message holds at most 20 different ones.
- **`src/app/api/servers/[id]/stream`**: Server-Sent Events (GET, members only). New, edited and deleted messages (each with its `channelId`), reactions added and removed (`reaction.added` and `reaction.removed`, with the person as `{ id, name }`), created, renamed, moved and deleted channels, and removed members reach every open client; there is one stream per server and the client keeps the channel it shows. `presence.changed` (`{ userId, state }`) and `typing` (`{ channelId, userId }`) arrive on it too, and a new connection first receives one `presence.changed` for every member of the server. The address may carry `?tab=<id>`, the tab the connection belongs to. The stream closes for a person who is removed from the server.
- **`src/app/api/servers/[id]/unread`** and **`.../channels/[channelId]/read`**: what the caller has not read in each channel of a server (GET, `{ channels: { <channelId>: { unread, mentions } } }`), and the read marker (POST `{ upTo: messageId }`, which moves the marker forward to that message's `createdAt` and never backward, then publishes `channel.read` to that person's own connections only).
- **`src/app/api/servers/[id]/channels/[channelId]/typing`**: POST with no body, for members who may post in the server. It publishes `typing { channelId, userId }` to the server and stores nothing. One call per three seconds per member; a faster one answers 429 with `Retry-After`. A guest in a server that is read only for guests gets 403.
- **`src/app/api/presence`**: POST `{ tab, visible }`. The browser says that one of its tabs came to the front or went to the back, so the server can tell a person with every tab hidden (idle after five minutes) from one who is looking.
- **`src/lib/realtime`**: `bus.ts` is the event bus (`publish` and `subscribe`, in the process's memory) with the event types, `message.ts` and `channel.ts` turn a row into an event (`channel.ts` also orders, moves and updates the client's list of channels), and `merge.ts` folds fetched pages and events into the client's message list. `presence.ts` holds who is connected (the state machine, in memory next to the bus), `presence-state.ts` is what the browser reads of it (the states, the order online first), `typing-limit.ts` is the one-per-three-seconds limit of the typing route, and `typing.ts` is the client's picture of who is typing, with the six-second expiry and the three forms of the line.
- **`src/lib/emoji.ts`**, **`emoji-data.ts`**, **`reactions.ts`**, **`reply.ts`** and **`format.ts`**: the server's check that a reaction is one Unicode emoji (ZWJ sequences, skin tones, flags and keycaps, at most 20 distinct per message) and the picker's list with English and Swedish search words; how the clients hold reactions (one group per emoji) and apply `reaction.added` and `reaction.removed`; the quote's excerpt; and the message parser that turns text into a tree of plain data (bold, italic, inline code, code blocks, http(s) links, mention tokens) from which React elements are built.
- **`src/lib/unread.ts`**, **`mentions.ts`** and **`mentions-server.ts`**: the unread rule (a message is unread for a member when its server-set `createdAt` is after their marker and someone else wrote it; with no marker the membership's day counts) in two grouped queries for any number of servers, the mention token `<@userId>` (accept, render, turn the composer's @Name into tokens and back, match members for the autocomplete) and the server's check that a token names a member. `realtime/unread.ts` holds the client's picture of what is unread and the tab title.
- **`src/app/api/user/terms`**: acceptance of the terms (POST `{ version, terms: true, age: true }`; 400 without both ticks, 409 for a version other than `TERMS_VERSION`).
- **`src/app/api/user/export`**: GDPR data export (GET, returns all of the user's data as JSON, with the terms version and the time of acceptance, the read markers, the mentions of the person, the person's reactions (emoji, message id and time) and, for each of their messages, its id, the message it answers (`replyToId`) and `editedAt`).
- **`src/app/api/user/delete`**: GDPR account deletion (DELETE, anonymises messages and deletes the account, also at Clerk).
- **`src/app/api/health`**: the sign-in status: authentication mode and whether Clerk is reachable with the key pair (200 or 503).
- **`src/proxy.ts`**: Clerk's proxy, no database access.
- **`src/lib/rbac.ts`**: role-based access control (thirteen functions, four of them for channels).
- **`src/lib/auth.ts`**: links the Clerk person to the database row, and holds `getAcceptedUser`, the terms gate every API route reads the person through.
- **`src/lib/terms.ts`**: `TERMS_VERSION`, the minimum age and `hasAcceptedTerms`.
- **`src/lib/public-user.ts`**: how a person is described to everyone except themselves. `toPublicUser` gives `{ id, name }` with the name computed on the server (`displayName` in `display-name.ts`), and `toPublicMember` and `toPublicMessage` build members and messages from it. Every route and server page that describes someone else goes through them.
- **`src/lib/validations`**: Zod schemas for every input.
- **`prisma/schema.prisma`**: the database schema (User, Server, Channel, Member, Message, ChannelRead, Mention, Reaction, Conversation, DirectMessage).

Frontend:

- **`src/app/(site-sv)`** and **`src/app/(site)/en`**: the pages in Swedish (root) and English (`/en`): two root layouts and a thin `page.tsx` per page that passes the language on.
- **`src/site/pages`**: the content of the pages, shared by both languages: the start page (`HomePage`, which sends a signed-in person to the server list and otherwise shows `Landing`, the landing page with sign-in), the About page with the same content for signed-in people (`AboutPage`), the app's home view with the server list (`ServersPage`, with `ServersList`, which shows the servers with the latest message first, or the first-time view for someone with no servers), the server chat with the channel column, the messages and the member list (`ServerChatPage`), joining through an invite link (`InvitePage`), account settings with the GDPR functions (`SettingsPage`), the acceptance screen shown in place of those pages until the terms are accepted (`TermsGate`, with the form in `src/components/auth/TermsAcceptance.tsx`), and five public text pages: the privacy policy, the terms, the guidelines, the report page and the accessibility statement (`PrivacyPage`, `TermsPage`, `GuidelinesPage`, `ReportPage` and `AccessibilityPage`, all laid out by `LegalDocument`).
- **`src/components/JoinInvite.tsx`** and **`CopyInviteButton.tsx`**: joining by pasting an invite link or code (`src/site/invite.ts` picks the code out), and copying a server's invite link, both in the server list and in the chat's side panel, for owners and moderators only.
- **`src/site`**: `routes.ts` (every address), `storage.ts` (the cookies and browser storage keys TheCord sets itself; a non-essential entry needs consent and a line in the policy first), `seo.ts` (metadata and alternate languages), `AppShell.tsx` (the page frame: `<html lang>`, Clerk, header and footer), `RichText.tsx` (reads the small inline markup in the legal texts and in the line under the sign-in button: **bold**, `code` and `[text](link name)`, where the link name is one of the pages (the terms, the privacy policy, the About page, the guidelines, the report page or the accessibility statement) or a fixed outside address) and `NotFound.tsx`.
- **`src/app/global-not-found.tsx`** and **`src/app/sitemap.ts`**: the bilingual 404 page and the sitemap with language alternates.
- **`src/components/chat`**: the chat components (MessageList, MessageInput, ChatContainer, MembersList), the channel column (`ChannelList`, and `ServerWorkspace`, which holds the live connection for the column and the chat, posts the read of the open channel and tells the server when the tab is hidden or shown, and `PresenceContext`, which carries who is online from the workspace to the member list), `MessageText` (a message drawn from the parser's tree, with its mentions shown as @Name), `ReactionChips` (the chips and the tooltip with the names), `EmojiPicker` (the offline picker) and `useMessageStream`, the hook that keeps the channels and the message list live through the stream.
- **`src/components/settings`**: GdprActions for export and deletion.
- **`src/i18n`**: the English and Swedish dictionary (`dictionary.ts`, with `getT` for server components), the provider for client components and the language switch in the header.
- **`src/components/Footer.tsx`**: the footer. On top, a row of links to the privacy policy, the terms, the guidelines, the report page and the accessibility statement; below it, "Built by" with the link to the source on GitHub (and About TheCord for a signed-in person). The chat view has no footer.
- **`src/components/Header.tsx`**: the header. The logo points to the server list for a signed-in person and to the start page for a visitor. The account control on the far right (the sign-in button, and after sign-in the avatar with Clerk's menu) is the kit's `AccountControl`; its colours come from `--account-*` in `theme.scss`, and Clerk's box gets the same colours through `accountAppearance()` in `src/site/AppShell.tsx`. In demo mode the control holds the user switcher, which also offers "Signed out".
- **`src/styles/theme.scss`**: all styling.
- **`src/app/favicon.ico`**, **`src/app/icon.svg`** and **`src/app/apple-icon.png`**: the browser icon in tabs, bookmarks and on the home screen: the header's T with the mustard dot on the page's charcoal background. It is drawn on a 16 px grid, so the T's edges sit on whole pixels at 16, 32 and 48 px (the icon file holds exactly those three sizes). Next.js reads the files in `src/app` and adds the links to the page head itself.

Configuration and infrastructure:

- **`Dockerfile.deploy`**: builds the production image (the standalone bundle from `next.config.ts`).
- **`.github/workflows`**: `ci.yml` (lint and tests) and `deploy.yml` (deployment after green CI).
- **`next.config.ts`**: standalone output, security headers and the shared 404 page (`globalNotFound`).
- **`prisma/migrations`**: database migrations. `20261214090000_add_channels` is written by hand: it gives every existing server a `general` channel and moves every existing message into it, in one transaction. `20261214120000_add_terms_acceptance` adds the two nullable terms columns to `User`. `20261214150000_add_read_markers_and_mentions` creates the two new tables `ChannelRead` and `Mention` and an index on `Message`; it changes no existing row. `20261214180000_add_replies_reactions_and_edited_at` adds `replyToId` (set to null when the original is deleted), `replyToDeleted` (false) and `editedAt` (null) to `Message` and creates `Reaction`, unique on (message, person, emoji) and cascading with the message and with the person; every existing message keeps its text and gets no reply, reaction or edited time.
- **`package.json`**: dependencies (Next.js 16, Prisma, Zod, Vitest, Clerk).

### CI/CD

Features are built in vertical slices (for example Auth, Server CRUD, Messaging). Each slice goes through a branch and a pull request, so `main` can always be deployed. CI (`ci.yml`) installs with a frozen lockfile, generates the Prisma client and runs lint and the tests on every push and pull request to `main`. When CI is green on `main`, Deploy (`deploy.yml`) signs in to the server over SSH with a key that may run one single command, so it can deploy this project and nothing else. The server's own deploy script then applies the migrations, builds the image (with the dependency audit) and swaps the container. If the migrations or the build fail, the deployment stops before the swap and the running version stays up. The full flow is in [docs/architecture.md](docs/architecture.md#deploy-flow).

### Production

The app runs as a container on a Linux server I administer myself, with PostgreSQL 16 on the same server. Every application on the server has its own Docker network. Outgoing traffic to the internet is blocked except to Cloudflare's address ranges, where Clerk is reached, and the server's other services are closed to the container. The database `thecord` is reached over the application's own network; `DATABASE_URL` and `DIRECT_URL` get the same value, and the deploy script applies the migrations before every deployment. Clerk is the only external service the app calls. `GET /api/health` shows whether sign-in works.

## Privacy and data

**What is stored.** Only the personal data the app needs: `email`, `clerkId`, `name`, `termsVersion` and `termsAcceptedAt` (which version of the terms the person accepted and when, kept as proof of that consent), the read markers (`ChannelRead`: which member has read which channel up to when, kept to show what is new to them) and the mentions (`Mention`: which message mentions which person), the reactions (`Reaction`: the emoji, the message and the time, with a link to the person), the link from a reply to the message it answers (`replyToId`) and the time of the last edit (`editedAt`), and the servers', memberships' and messages' own fields. The app and the database store no IP addresses, location data or device fingerprints. The server's edge (Caddy) does log every request with time, IP address, method, path without the query string, status code, size and response time, without headers or cookies, for at most 14 days.

**Who sees your email.** Your email address reaches only you: the settings page, your own data export (where other members show up as a count), the sign-in in `src/lib/auth.ts`, and the demo mode, where the user switcher shows its own user. Everything that describes someone else (a member, a message author, a server owner, the author of the latest message in the server list) goes through `toPublicUser` and carries only `{ id, name }`. The name is computed on the server: the name, or the part of the address before the @ when there is no name. The database queries read the `email` column for exactly that, and no route or server page passes it on, so a response from `/api/servers` and its sub-routes, and the props of the chat's client components, have no `email` key. The events in the live stream (`/api/servers/<id>/stream`) carry the same public shape, so they hold no email address either; that includes `reaction.added` and `reaction.removed`, which name the person as `{ id, name }`, and the names listed under a reaction chip.

**Presence and typing.** Whether a person is online, idle or offline, and that they are typing in a channel, is kept in the memory of the running server only (`src/lib/realtime/presence.ts`) and is never written to the database or the backups. While you are connected, the members of your servers see whether you are online and when you are typing; a few seconds after you close the last tab nothing is left. The events carry your id and the state, no name and no email address, and reach only the members of the servers you belong to. The privacy policy says the same in both languages.

**Export.** From Settings (`/settings`) a person downloads their personal data as a JSON file with their profile (including `termsVersion` and `termsAcceptedAt`), memberships, owned servers, read markers (the channel's name and `lastReadAt`), the mentions of the person (the server, the channel and the time), their reactions (the emoji, the message id and the time) and messages (each message with its id, the name of its channel, the message it answers and the time of its last edit). That covers the GDPR rights of access and data portability. The file holds the person's own email address and nobody else's: the members of an owned server show up as a count.

**Deletion.** Account deletion on the same page removes the profile and all personal data. The person is deleted at Clerk first; if that fails the deletion stops, so no half-deleted account remains. Then the person's messages are anonymised by removing their link to the account, so the conversation stays whole for the other members. A deleted user shows as "Deleted user" ("Raderad användare" in Swedish), also for people who have the server open at that moment: the deletion sends `member.removed` for every membership that goes away. Messages left behind after a deletion cannot be deleted one by one; they go when the server is deleted. The person's own servers, memberships and personal data are deleted completely, with cascade delete, servers with all their members and messages. The read markers go with the membership and the mentions and the reactions with the account, in the same cascade. A reply whose original is deleted keeps its text and loses the link.

**Privacy policy and terms.** The privacy policy (`/integritet`, `/en/privacy`) and the terms of use (`/villkor`, `/en/terms`) are public pages in both languages, in effect from 2026-12-14. Konrad Dahl is the data controller as a private individual, and the contact is contact@konradsystems.se. The texts live in the dictionary (`privacy` and `terms` in `src/i18n/dictionary.ts`), written separately in Swedish and English with the same sections, and are shown by `LegalDocument` with the same layout as the settings page. The policy describes what this section says: which data is stored (the version of the terms accepted and the time, as proof of acceptance, included), who sees what, how long it is kept, export and deletion, Clerk as data processor with a shared responsibility (Clerk holds the sign-in, TheCord the app's data and the link to the Clerk person), the hosting and the server log, and which cookies and browser storage are set (Clerk's sign-in cookies and storage, and the `debug-mode` setting saved when the "Show blocked actions" switch is used). The backups (a nightly database copy and Hetzner's daily server image, both kept 7 days) are run by the server's operations and documented there. A change to what the app stores, for how long, with whom, or what other members may see changes the texts in the same commit.

**Cookies.** `src/site/storage.ts` lists every cookie and storage key TheCord sets itself, and a test fails when the code sets one that is missing from the list or when the policy stops matching it. Today every entry is functional (`debug-mode`, and `demo_user` in demo mode only), so there is no cookie banner.

## Guidelines, reporting and accessibility

Three more public pages, in both languages and with the same layout as the policy and the terms. Their texts live in the dictionary as `guidelines`, `report` and `accessibility`, with the same sections in both languages.

- **Community guidelines** (`/riktlinjer`, `/en/guidelines`): what is not allowed, what owners and moderators are expected to do, what happens after a breach, and the minimum age of 13. The text explains the terms and never goes against them; its description of the roles follows `src/lib/rbac.ts` (the owner deletes messages, removes members and deletes the server; a moderator deletes messages and removes guests).
- **Report a problem** (`/rapportera`, `/en/report`): how to report abuse and illegal content (to contact@konradsystems.se, with the server name, the invite link or the message details, and a description), how to report a security problem (the repository's private vulnerability reporting, as in `SECURITY.md`, or the same address), what we do with a report, that the reporter is never named to the person reported, and 112 in an emergency.
- **Accessibility** (`/tillganglighet`, `/en/accessibility`): what is supported and the known gaps, both checked against the code and `theme.scss` (keyboard, focus outlines, `<html lang>`, rem-based sizes, the palette's contrast values, `prefers-reduced-motion`; the gaps are no skip link, dialogs without a focus trap, new messages that are not announced, a fixed root size in px, weak borders on fields and cards, and quiet text just under 4.5:1 on the lightest surface). When any of that changes in the code, the page changes in the same commit.

## Testing

880 unit tests in [Vitest](https://vitest.dev), across seventeen areas:

- **RBAC functions** (43 tests): every permission rule for message, member, role and channel handling, written from BDD scenarios. The channel rules cover create, rename, reorder and delete for the owner, a moderator, a guest and an outsider, the last channel of a server, and a message reached through the wrong channel.
- **Zod validation** (25 tests): correct input validation and protection against injection.
- **The invite system** (13 tests): code generation, the join flow and the security logic.
- **Sanity tests** (3 tests): basic smoke tests.
- **Languages and addresses** (37 tests): `langOf`, `otherLang` and `pathTo` for every page, the same keys in both dictionaries, metadata and the sitemap with language alternates (the privacy policy, the terms, the guidelines, the report page and the accessibility statement included), the channel address in both languages (`pathTo`, `matchRoute` and `otherLang`), and a test that keeps every page address out of hand-written strings outside `routes.ts`.
- **Invite links** (4 tests): the code is picked out of a pasted link in either language or taken as it is, and text that is no invite is refused.
- **Relative time** (4 tests): "now", minutes, hours, days and dates in the server list's latest-message line, in both languages.
- **Personal data in responses** (22 tests): `toPublicUser`, `toPublicMember` and `toPublicMessage` never let an email address through, and the responses from the member, channel, message and server routes (with fake database rows that carry addresses) and the props of the server-rendered chat page lack both the `email` key and every address.
- **Invite code visibility** (14 tests): a guest's responses from the server routes and the props of the server list and the chat page carry no `inviteCode` key, an owner's and a moderator's do, and the Copy invite link button shows in an owner's and a moderator's row and not in a guest's.
- **Legal and help pages** (13 tests): the privacy policy, the terms, the guidelines, the report page and the accessibility statement have the same sections, blocks and list lengths in both languages and take effect on 2026-12-14, every link in the texts points to a known name and no markup is left in the rendered page, all five pages render in both languages, and the footer's link row with the five links sits above the "Built by" line.
- **Cookies and storage** (5 tests): every use of `document.cookie`, `localStorage`, `sessionStorage`, `indexedDB` and cookie-setting calls in `src/` must be on the list in `src/site/storage.ts`, no entry is non-essential, and the policy's Cookies section names exactly the entries set in production, in both languages.
- **Real time** (102 tests): the bus (delivery to that server only, unsubscribing, one shared instance on `globalThis`) and the shape of the events (14), merging events and fetched pages in the message list (26), the message and channel write routes publishing after the database has saved (26), the stream route with permissions, headers, heartbeat and closing (15), and the hook that reconnects, waits three seconds before showing "Reconnecting…", after thirty falls back to fetching every five seconds, hands over the channel and the reaction events and fetches a new channel's page over the open connection (21).
- **Channels** (98 tests): the channel-name schema (1 to 32 characters of lowercase letters, digits, dashes and å, ä, ö; a space becomes a dash; capitals become lowercase) and the create and update schemas (19), the channel routes with their status codes, the messages and the cursor staying inside one channel, a new server starting with `general` and the export naming each message's channel (30), the channel list on the wire (order, moving, applying stream events, 21), the channel column (the open channel marked, the owner's controls, delete confirmed on the button, the keyboard, 15) and the workspace (one connection for the server, only the open channel's messages, live updates of the list, a deleted channel moving the viewer on, Alt + Up and Down, 13).
- **Terms gate** (136 tests): `TERMS_VERSION` against the "Applies from" date of the terms and the privacy policy in both languages, the helper, and the demo users' versions in the seed (11); the acceptance route (401, 400 for each missing or untrue tick, 409 for another version, the version and time stored), every route that acts for a person answering 403 `terms_required` to a person with no version and to one on an older version, reaching no data first, keeping its 401 without a session, then 200 after accepting; the stream refused before and opened after; export, deletion, health and the acceptance route open; and a scan of `src/app/api` that fails when a route is neither gated nor on the open list (100); the acceptance screen in both languages with its links, the form's ticks, request and errors, and the four pages showing the screen and reading no data before acceptance (25).
- **Unread and mentions** (93 tests): the mention token (what the server keeps, a token of a non-member staying text, a removed member reading "Deleted user", two members with the same name told apart by id, the composer's @Name written back as tokens, the autocomplete's matching, 19); the unread rule checked against rows (own messages never unread, joining does not mark the history, the marker never earlier than the membership, 17); the routes over an in-memory database (unread and mention counts, the read marker moving forward only, `channel.read` reaching only the same member's streams and never another member's, 17); the workspace (marks, mentions, reads posted after a short wait only while the channel is open, visible and at its end, a read from another device, the tab title, 9); the dot and the count in the channel column and the server list and a mention in a message (9); the composer's keyboard (9); and the export's read markers and mentions, the cascades, the policy and this README (13).
- **Replies, reactions and formatting** (205 tests): the emoji check (a word, two emoji and an HTML string refused; skin tones, ZWJ sequences, flags and keycaps accepted; every emoji of the picker's list passes it) and the picker's English and Swedish search (33); the parser (every construct, nesting, unclosed markers staying text, raw HTML and `javascript:` or `data:` addresses staying text, a fuzz that only an http(s) address ever becomes a link, code blocks keeping their contents) and the drawn HTML holding no tag the person typed (55); the routes over an in-memory database under the real `rbac.ts` (a reply in another channel refused, a deleted original, the reaction toggle and its uniqueness, the emoji rules and the limit of 20, a guest of a read-only server refused both a reply and a reaction with 403 yet allowed to take back their own, the events' public shape, `editedAt`, 41); the reaction groups, the list's handling of `reaction.*` and delete events, the public shape built from rows and the quote's excerpt (21); the quote and the jump that loads older pages, the keyboard (R, the arrows, Escape), the chips and their tooltip, the offline picker, the reply bar, the edited mark and the refusal of a reaction, in English and Swedish (38); and the export of reactions and reply links, the cascades in the schema and the migration, the policy and this README, and the stream's events (17).
- **Presence and typing** (63 tests): the state machine (online on connect, idle five minutes after the last visible tab is hidden, back to online with a visible tab, the five second grace that a reload reconnects inside, offline after the last close, each person apart, 16); the routes and the stream over an in-memory database (a new stream first hears the server's members, alice sees bob online and offline when his stream opens and closes, a member of another server sees neither, the events hold no name or email, typing reaching only its own server, 429 with `Retry-After` inside three seconds, a guest of a read-only server refused, 16); the client's picture of who is typing (the three forms of the line in both languages, the six seconds, a message ending it, the policy and this README, 16); and the workspace, the dots and the composer (the line under the box, its expiry, the dots and their order, the visibility reports, the signal at most once per interval, 15).

The suite runs in CI and stops the deployment on a failure. Run it with `pnpm test`.

## A walk through the app

A new visitor lands on the start page. Signed out, they see a button that starts the sign-in at Clerk (Google), and under it a line saying that signing in accepts the terms and the privacy policy (both linked). After signing in, a person who has not accepted the current terms sees the acceptance screen: two checkboxes (the terms and the privacy policy, both linked and opening in a new tab, and "I am at least 13 years old"), an accept button that stays off until both are ticked, a sign-out, and the data export and the account deletion below. Accepting shows the page they came for, so an invite link still joins them. Everyone who signed up before the gate sees the same screen once, and everyone sees it again when the terms get a new version. Then they arrive at the server list, the app's home view. Someone already signed in goes straight there, also when they open `/` or `/en`.

Someone in no server sees a first-time view with two ways in: start a server, or join one by pasting an invite link or code. Someone with servers sees them with the most recent message first (sender, the start of the message and the time), and can create a server or join one with an invite from the top of the list. An owner can switch a server to "Guests read only" and delete it from the list.

Creating a server takes a name and a choice of who may write: everyone, or "Guests read only" (`isRestricted`), where only the owner and moderators write. The new server opens at once, and its side panel has the button that copies the shareable invite link (every server gets a unique invite code, and only owners and moderators see the button and the code). The side panel also shows the person's role in the server and a button back to all servers.

Whoever gets the link signs in through Clerk (if they are not signed in already), joins as a Guest and lands straight in the server's chat. The link follows the language of the interface where it was copied (`/invite/<code>` in Swedish, `/en/invite/<code>` in English), and both open the same server.

The chat has three columns: the server's channels on the left with its name on top, the messages in the middle and the member list on the right. A channel is listed as `# name` and the open one is marked. Every server starts with a channel named `general`, and the owner adds more with the + above the list. Each channel has a small menu with rename, move up, move down and delete; delete is confirmed on the button, and a server always keeps its last channel. Names are lowercase letters, digits and dashes (å, ä and ö allowed, up to 32 characters), and a space turns into a dash as it is typed. Opening a channel shows its own messages; every channel has its own address (`/servers/<id>/<channel>`, `/en/servers/<id>/<channel>`), and a server's own address opens its first channel. The list works with the keyboard (the arrow keys, Home and End move between channels, Enter opens one), and Alt + Up and Alt + Down open the channel above and below. A change to the list reaches everyone with the server open, and someone looking at a channel that is deleted moves on to the first one left. A new, edited or deleted message reaches everyone with the server open within a second: the page asks for nothing, the server sends each change as it happens. If the browser loses the connection, the line "Reconnecting…" shows after three seconds, and when the connection is back the latest messages are fetched again, so nothing is missing and nothing shows twice. Names are coloured by role (Owner mustard, Moderator teal, Guest grey). Your own messages have edit and delete buttons; Edit opens editing in place.

In the member list every member has a dot: filled and green for online, half filled and mustard for idle, an empty ring for offline. Inside each role the people who are online sit above the others. Someone is online while at least one of their tabs is open and in front, turns idle five minutes after every tab is hidden, and goes offline when the last tab closes (a reload inside a few seconds does not show). While someone types in the channel you have open, a line under the message box says so and fades away six seconds after their last keystroke, or at once when their message arrives.

Messages you have not read show up without opening anything. A channel with unread messages has its name in full colour and a dot, a message that mentions you adds a mustard count (and the message is marked in the list), and the server list shows the same per server. A channel counts as read when it is open, the tab is in front and the list is scrolled to the newest message; what you read on one device clears on your others. Typing @ in the message box lists the server's members: the box shows @Name, and the message carries the member's id, so two members with the same name stay two people. A member who has left reads as "@Deleted user".

Every message has a small menu on hover (and on keyboard focus): add a reaction, reply, and for your own messages edit and delete. Reply opens a bar above the message box naming who is answered; Escape or its button cancels it, and with a message in focus (arrow keys move between messages) R starts the reply. The sent message carries a one-line quote of the original, and clicking the quote scrolls to it and marks it for a moment, fetching older messages first when the original is far up; a reply whose original was deleted says "Original message deleted". The reaction picker (common emoji first, then groups, with a search box that finds emoji by English and Swedish words) opens beside the button, works from the keyboard (arrows, Enter, Escape) and calls no server until an emoji is chosen. Under a message a chip shows each emoji with its count; yours is marked, a click adds or takes back your reaction, and hovering or focusing a chip lists the names. A guest of a server that is read only for guests sees the chips and the lists, can take back a reaction of their own, and is offered no way to reply or add one (the server answers 403 if they try). Text is formatted as it is read: `**bold**`, `*italic*`, `inline code`, fenced code blocks and http(s) links (new tab, `rel="noopener noreferrer nofollow"`); anything else, raw HTML included, is shown as typed. A message that was edited shows (edited), and its time on hover.

The owner manages members in the side panel. Every member has an expandable row with the actions for that member. A Guest has a role dropdown where the owner can promote them to Moderator. The owner can remove any member except themselves; a moderator can remove guests and no moderator or owner. Removal is confirmed on the button.

Deleting messages follows the role matrix: everyone deletes their own, moderators and owners delete guests' and other moderators' messages, and only an owner deletes an owner's. The delete button shows only to people allowed to use it. Under the server's name sits the "Show blocked actions" switch: it also shows the buttons the role lacks permission for, and the server refuses them, so the rules can be tried out in the interface.

In Settings (`/settings`) a person sees their profile and the number of servers they own and belong to. The GDPR section has "Export Data" (a downloadable JSON file) and "Delete Account" (a two-step confirmation that deletes the account for good).

## Design decisions

Authentication is Clerk's problem; authorisation is my code. Skipping my own OAuth flows, token refresh and session handling lets me spend the time on the RBAC logic: who may do what.

The app is a monolith with the frontend and the backend in one build. The Next.js API routes ship with the frontend code, which keeps deployment simple and the moving parts few.

The terms gate sits in one function next to the sign-in, `getAcceptedUser`. The version lives on the user row and the proxy runs on every path without database access, so the proxy has no part in it. The routes that must stay open read the person with `getAuthenticatedUser`, which does not gate, and a test keeps that list short. The version is a date held in one constant and compared for equality, so any change of version asks everyone again, and the same date is the "Applies from" line of the texts.

Messages reach the clients over Server-Sent Events the moment they are saved. The app first polled every two seconds, because WebSockets were out while it ran on Azure Static Web Apps, which needs SignalR as a separate service for them. On its own server a one-way stream over plain HTTP is enough: the browser's `EventSource` reconnects by itself and no new dependency is needed. Every writing route (create, edit, delete, kick) publishes an event on the bus in `src/lib/realtime/bus.ts` once the database has saved, and `GET /api/servers/[id]/stream` passes the events to every open client in that server (with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, and a comment line every 25 seconds so no proxy closes a quiet connection).

The stream keeps no history. When the client starts, and every time the connection comes back, it fetches the latest messages as before and then lays the events on top, per message id, so a break leaves no gap and no duplicate. Events that arrive while the page is being fetched wait and are applied after it. If the stream is gone for 30 seconds the client fetches the page every 5 seconds until it is back. If a fetch fails while the stream is up the client tries again after 3 seconds, waiting longer after each failure (at most 30). That is the only polling left.

What is unread is computed on the server and kept per member and channel (`ChannelRead`), so a reload and a second device agree. The client does not guess a count: it marks a channel from the stream's `message.created` between two answers from `GET /api/servers/[id]/unread`, and takes the server's answer whole on every (re)connect and after every `channel.read`. A read is posted only when the channel is open, `document.visibilityState` is visible and the list is scrolled to its newest message, a short wait after the last change. `channel.read` is the one event about a single person: the stream route drops it for every connection but the one of the member it names, and leaves that member's id out of the frame. A mention is a token `<@userId>` in the stored text, because names are not unique; the server turns the token of a non-member into plain text, so every stored token names someone who could be mentioned, and a reader shows a token whose person left as "@Deleted user".

Channels share that stream. It stays one per server, and every event names its channel (`channelId` on a message, the channel itself on `channel.created`, `channel.updated` and `channel.deleted`), so a client filters by the channel it shows and keeps the whole channel list live. Opening another channel keeps the connection and fetches that channel's recent page over it, which keeps one connection per open server, and keeps the keyboard focus in the channel list. The sequence number that orders messages sent in the same moment counts inside a channel, and the cursor for older messages looks only at the channel's own messages.

The channels migration is written by hand because Prisma cannot fill a new required column for rows that exist. It adds the column as optional, moves every existing message into the `general` channel it gives each server, and only then makes the column required, all in the one transaction a multi-statement migration gets, so a failure leaves the database as it was.

Presence and typing are signals, so they are kept in memory and never in the database. `presence.ts` holds one entry per person with their open connections; a connection is a stream and belongs to a tab, and each tab says through `POST /api/presence` when the browser's `visibilitychange` fires. The only timers are the two that the rule itself needs: five minutes of hidden tabs before idle, and a five second grace after the last connection closes so that a reload does not flicker. A change is announced as `presence.changed` to every server the person belongs to, after a lookup that is read at announce time, so two quick changes arrive in order. Typing is a POST the composer sends on a keystroke, at most once per three seconds; the clients keep each name for six seconds and drop it when that person's message arrives. Like the bus it knows only this instance.

The bus lives in the process's memory, on `globalThis` like the Prisma client, so it reaches only clients connected to the same instance. The app runs as one container, so that is enough. To run several instances the bus moves to Postgres `LISTEN/NOTIFY`; `publish` and `subscribe` in `bus.ts` are the only things that change, no route and no component.

Replies, reactions and formatting add three things to the stream and to the data. A reply is `Message.replyToId`, with the database setting it to null when the original is deleted; because the column then no longer says that a message was a reply, the delete route sets `replyToDeleted` on the replies in the same transaction, and the clients do the same on `message.deleted`, so the quote reads "Original message deleted" at once and after a reload. A reaction is a row unique on (message, person, emoji), added and removed through two routes, each publishing `reaction.added` or `reaction.removed` once the database has saved; the limit of 20 different emoji is counted under a lock on the message's row so two reactions at once cannot pass it. Replying and reacting use `canPost`, the rule that already decides who writes, and taking one's own reaction back asks only for membership. The picker's emoji and their search words are a list in the code, because it must work offline and pnpm audit must stay clean without a new dependency; what the server accepts is wider than the list (any single Unicode emoji). Formatting is a parser that builds a tree of plain data and React builds elements from it, so no text is ever inserted as markup (there is no `dangerouslySetInnerHTML` anywhere); an opener without a closer stays as typed, and a link needs an address that parses as http or https.

Zod is a choice for type safety as much as for validation: the schemas generate the TypeScript types, so the frontend and the backend share exactly the same idea of valid data, and the compiler speaks up when a schema changes.

All styling sits in one file (`src/styles/theme.scss`) with no component modules. It was the fastest to build and to keep consistent. The price is component encapsulation and a risk of name clashes at a larger scale.

The RBAC functions are pure functions that take ids and return a boolean. No classes, no state, which makes them testable without a mock database and keeps authorisation apart from the business logic. The permission matrix lives in code and outside any database table, so the logic is visible and versioned. Dynamic permissions would need a new design.

Only owners and moderators get a server's invite code: the server routes leave `inviteCode` out of a guest's response, and a guest sees no Copy invite link button. Joining with a link still gives the Guest role.

Security is built in layers: Zod validates input, Prisma prevents SQL injection, React prevents XSS, headers prevent clickjacking, RBAC checks permissions and the container runs with the least privilege possible. No layer is perfect, and together they cover most of it. The layers in detail are in [docs/architecture.md](docs/architecture.md#security-layers).

## History

TheCord began as a project in the course Molntjänster och säkerhet (Cloud services and security, Practical DevOps Production) and showed secure operations with automated pipelines and role-based access control. The course is over, and I now run the project myself.

The assignment called the user groups "circles". In the code and the interface they are called "Server" throughout, as in Discord and Slack. A Server is functionally the same as a Circle: a closed user group with role-based access control. The app has no direct messages and no friends: everything happens in servers. The `Conversation` and `DirectMessage` tables remain in the schema from the original assignment, and nothing in the interface uses them.

The app first ran on Azure Static Web Apps, since the course required Azure, and then on Vercel with its database at Supabase. In August 2026 it moved to its own server. The biggest technical challenge on Azure was Next.js middleware creating redirect loops against Static Web Apps' own sign-in; the fix back then was to remove the middleware. With Clerk there is a proxy again (`src/proxy.ts`).

Next.js 16 made route parameters asynchronous, which meant refactoring every dynamic route.

Known trade-offs: the event bus lives in the process's memory and reaches only the running instance (one container; several instances need `LISTEN/NOTIFY`, see Design decisions), a monolith, and a single SCSS file.

## Preview on the maintainer's server

On the server TheCord runs on, the `preview` command (documented in the server's `system_bash_utils.md`) runs the app as a process: `preview start thecord <port> --src <clone>`. It starts a temporary PostgreSQL 16 as a process on a unix socket, runs `pnpm exec prisma migrate deploy`, loads the invented data from `prisma/preview-seed.sql` and starts the app. A preview always runs the demo login (`AUTH_MODE=demo`; the `--demo` flag is accepted and changes nothing), so it calls no service; the typefaces are in the repository under `src/fonts`. `preview stop thecord` removes the process, the database and the tunnel.

## Documentation

- [docs/architecture.md](docs/architecture.md): the request path, data model, roles and permissions, security layers and deploy flow.
- [CONTRIBUTING.md](CONTRIBUTING.md): the checks a change must pass, branches, pull requests and commit style.
- [SECURITY.md](SECURITY.md): supported versions and how to report a vulnerability privately.
- [CHANGELOG.md](CHANGELOG.md): what changed in each release.
- The git history shows how every part was built.

In the source, the RBAC functions are commented with their rules and usage examples, the API routes are documented with parameter types and return values, and the Zod schemas carry an error message for every check.

## License

[MIT](LICENSE) © 2026 Konrad Dahl
