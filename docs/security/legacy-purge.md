# The cut-over of a server, and what happens to what was said before

Before end-to-end encryption, TheCord stored every message, file and name readable. This page says what happens to that, server by server, in what order, what the owner is told first, and when the sentence "nobody at TheCord can read this server's history" becomes true. It describes the code in `src/lib/legacy-cutover.ts` and `src/lib/sealed-names.ts`. All of it answers 404 while `E2EE_ENABLED` is off.

## The three steps

1. **The switch** (`POST /api/servers/[id]/e2ee/switch`). The owner, and only the owner, switches one server, once. It cannot be undone. The page first shows what disappears (`GET /api/servers/[id]/e2ee` carries the counts: messages, files and their size, earlier texts of edited messages, reactions, copies of reported text), and the switch is refused unless the request says `acknowledged: true` and carries the sealed names (below). A proof of the second factor younger than ten minutes is required, as for handing a server over.
2. **The freeze.** From the switch on, every route that would write plaintext into the server answers `409 legacy_frozen`: a new message, an edit, a new reaction, a file for a plaintext message and a new pin (with `E2EE_ENABLED=true` the routes that take a plaintext message, edit or reaction refuse earlier, for every server, with `409 end_to_end_required`, so the `legacy_frozen` a person meets comes from a pin or a file upload). What is said now is said encrypted. The old messages stay readable, in a list that is read-only, and the place of the composer says that the earlier messages are read-only and not encrypted. Deleting a message, taking a reaction back and lifting a pin still work, because they only take something away. Nothing is copied into the encrypted server: there is no migrate-by-admin path, because an admin could only post the old text under their own name, and D-0417 deletes it instead.
3. **The purge** (`POST /api/servers/[id]/e2ee/purge`). Whenever the owner chooses after the switch, again once and again with the acknowledgement and a fresh proof, the frozen plaintext is deleted in one transaction: every message of the server with its reactions, mentions, edit trails and file rows, the files uploaded and never sent, and the copy of the reported text in the server's reports (`Report.targetText`; the report's reason and the reporter's own note stay). The search vector is a generated column of the message, so it goes with the row. After the commit the files are removed from the disk, then `VACUUM (FULL)` runs on `Message`, `MessageEdit`, `Reaction`, `Mention`, `Attachment` and `Report`, which writes each table to a new file without the deleted rows, removes the old file and rebuilds the indexes, the GIN index of the search vector among them. A plain `VACUUM` is not enough: on a scratch Postgres a deleted and vacuumed message was still readable in the table's file. What stays: the write-ahead log holds the text until its segments are overwritten, the freed blocks on the disk hold it until they are reused, and the backups hold it for 7 days. A purge that fails halfway leaves nothing deleted and no log entry, and the owner can run it again.

Both acts write one entry in the moderation log (`E2EE_SWITCH`, `LEGACY_PURGE`), shown to the owners and moderators.

## The window

Deleting a row does not delete it from a backup. The database is backed up for 7 days (`LEGACY_BACKUP_WINDOW_DAYS` in `src/lib/legacy-cutover.ts`; the privacy text names the same 7 days), and the nightly dump holds the old rows until it is replaced. So the claim "the operator cannot read this server's history" is **false on the day of the purge and true 7 days after it**. The status the owner reads (`GET /api/servers/[id]/e2ee`) carries `purgedAt`, `backupsRollAt` (the purge plus 7 days) and `backupsRolled`, and the settings page says which of the three it is. The date is computed from `Server.legacyPurgedAt`; no job runs for it, because nothing has to happen at that moment.

## The names

A server's name and its channels' names are text a person typed, so the switch seals them too (`ServerNames.switchNames` in `src/lib/e2ee/names.ts`). The owner's device makes a 32-byte name key that no server ever holds, seals the server's name and each channel's name with AES-256-GCM (the kind and the row's id are in the authenticated data, so a server that moves a sealed name to another channel is found out when it is opened), and the switch stores the sealed bytes in `nameSealed` and overwrites each plain `name` with the row's own id, in the same transaction. A switch whose names do not match the server's channels is refused (409 `names_mismatch`) and writes nothing. The moderation log's earlier entries about who reads a channel carried the channel's name as text; the switch clears it, and a later one carries only what changed. After the switch, a channel is made and renamed with `sealedName`, and the server is renamed with `sealedName`; a plain `name` is refused (`sealed_name_required`).

The switch is made from the server's settings on the chat origin, the page that runs the encryption (`DeviceEncryptionPanel`, mounted by `ServerSettingsView` when the chat client gives it `openDevice`; the main origin's page gives none and its button stays off, with the sentence that the switch can be made only from the encrypted app). The owner's device is opened for that panel alone, so the settings of a moderator, of a server already switched and of a server while the encryption is off never start the worker. The button is on once the box is ticked and the device is open with its identity set up; while it opens, the page says so, and an error reads as the server's own page reads it when the device cannot start. What the click does, in this order, with nothing sent to the switch route until every step has passed: the device is in the server's group (made there when the owner's device is the first to open it), it makes the name key and sends it into the group, it reads the server's name and every channel's id and name from `GET /api/servers/<id>/e2ee` (every channel the server has, a private one the owner is not listed on included, because the route refuses the switch unless every channel is named and no role reads a private channel's list once the encryption is on), it seals them under that key, and only then does the request go out. After the server accepts it, the key is sent into the group once more, for a device that had the server open and took the first message before it knew the server was sealed. A device whose identity is not set up, or that is not yet in the group, cannot switch: the key could not reach anybody, and a server whose names only one browser's storage can open must not come out of an irreversible step.

The key reaches the other members inside the server's group, as a signed message from an owner or a moderator, and a device accepts it only from a person who is an admin of that group. A member who joins later gets it when an admin's device sends it again after admitting them. The channel list, the card of a server and the search by name run on the opened names, on the device; the server is never asked, so it learns no query. An invite already carries the server's name sealed under a key in the link's fragment (`Invite.preview`).

What draws them (all of it behind `E2EE_ENABLED`):

- `ServerChatPage` hands a switched server's header, icon, leave question and rail tile no name at all, only a marker that it is sealed, and gives `EncryptedServerWorkspace` the server's `nameSealed`. The row's id is never put in the page's props or drawn.
- `EncryptedServerWorkspace` calls `names.receiveKeys(groupId, serverId)` before it reads the channels, at load, on the stream's reconnect and on every `e2ee.message` of the group (reading the channels acknowledges every message of the group, the key's among them, so the key is taken first). The name of the server is opened with `names.serverName`, and `SealedNames.tsx` carries it to the header. A device that holds no key yet shows "Encrypted server" and "Encrypted channel"; the names appear in the open page when the key arrives, with no reload.
- `ServerWorkspace` opens the channels' names with `names.channelNames` whenever its list changes or the device took in something new, and draws the opened name (or the placeholder) in the list, the bar over the messages, the search filter and the notification menus. The search box also lists the channels whose name matches (`names.searchChannels`) above the message hits; the query stays on the device.
- A server's owner's device sends the key into the group (`names.publishKey`) once a page of it is open and again after it admitted a device, so a member who joins later reads it. A moderator's device sends it again only after admitting a device, and only if it holds the key.
- The invite page reads `#<token>.<key>`, sends the token and opens the sealed card with the key; a link with no key, or a key that does not open the card, shows the placeholder.

Not part of this: making a channel and renaming one or the server from the pages (the routes take `sealedName`; the forms still send `name`), a link that carries a key from the invite controls, and the other pages that list servers (the list of servers, the messages page's rail).

## History on a person's own new device

A device added to a group reads nothing from before it joined; that is the rule for a new member and for a new device alike (MLS gives it no key of an earlier epoch). A person's own new device may ask for the history, and only another device of the same person can give it, after the person approves on that device (`requestHistory`, `approveHistory`, `receiveHistory` in `src/lib/e2ee/dm.ts`; the format is in `src/lib/e2ee/dm-history.ts`). The pieces are sealed under a key made for that transfer, stored as blobs of the group of the person's own devices, which nobody else is in, and deleted when the new device says it has them. On the messages page the Encryption block carries it: a new device has a button that asks and says asked, waiting or taken in, and a device that holds the history lists each open request by the new device's short id (the first 8 characters of its id) and the time it asked, with a button that sends it and says how many conversations and messages went. A person who joins a conversation or a server reads nothing from before their join, whatever a device of the other person holds.

## What the purge does not delete

- The direct messages. They are legacy per conversation and have their own cut-over (the conversation list labels a conversation that still holds plaintext).
- A channel's topic and a server's description. They are text a person typed and are not yet sealed.
- The reason a moderator typed on a ban, a time-out or a removal, and the reporter's own note on a report.
- Anything in a backup made before the purge, for the window above.

## The production run

The switch and the purge cannot be undone on live data, so the first run is for one test server, by its owner, and waits for a go. Nothing in the repository runs it. The steps:

1. The migrations `20261219100000_server_e2ee_cutover` and `20261219110000_sealed_names` are applied (`prisma migrate status`), and `E2EE_ENABLED=true` is set for the instance.
2. The owner has the encryption set up on the device (the identity and the recovery key, from the server's own page) and opens the test server's settings on the chat origin, where the switch button is on; the page shows the counts (the same as `GET /api/servers/<id>/e2ee`).
3. The owner switches. The device puts the name key into the server's group, then the request is `{ "acknowledged": true, "names": … }` with the names from `names.switchNames` (see "The names").
4. Check the freeze. With `E2EE_ENABLED=true` a `POST` of a plaintext message answers 409 `end_to_end_required` for every server, switched or not, because that refusal comes first (`plaintextRefused`, then `frozenRefusal` in `.../messages/route.ts`); a write that only the cut-over refuses shows `legacy_frozen`, for example `PUT .../messages/<id>/pin` or a file upload to a channel. Neither writes a row.
5. The owner purges (`{ "acknowledged": true }`). The answer lists what was deleted and which tables were vacuumed.
6. Check, read-only, that nothing is left (replace `<id>` with the server's id):

```sql
SELECT count(*) FROM "Message" WHERE "serverId" = '<id>';                                  -- 0
SELECT count(*) FROM "Attachment" a JOIN "Channel" c ON c.id = a."channelId" WHERE c."serverId" = '<id>' AND NOT a.e2ee; -- 0
SELECT count(*) FROM "Report" WHERE "serverId" = '<id>' AND "targetText" IS NOT NULL;      -- 0
SELECT "name" FROM "Server" WHERE id = '<id>';                                             -- the id, not a name
SELECT "name" FROM "Channel" WHERE "serverId" = '<id>';                                    -- ids, not names
```

7. Seven days later, `GET /api/servers/<id>/e2ee` says `backupsRolled: true`, and the nightly dump taken before the purge has been replaced. Only then is the claim for that server true.

A dump or an upload folder that was copied before step 5 holds the old rows and files; the second sentence of the window is about those too.
