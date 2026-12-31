# The readable messages from before the encryption

This is a record of what TheCord stored before its end-to-end encryption, when it was deleted, and what is left.

**What there was.** Until the encryption was switched on, every message in a channel or a direct conversation was stored so that the server could read it, and so was every file sent with one, with the reactions, the mentions and the earlier texts of edited messages.

**When it was deleted.** All of those messages and files were deleted from the service by 25 December 2026.

**The backups.** Deleting a row does not delete it from a backup. A nightly copy of the database is kept 7 days, and the daily image of the whole server, which holds those copies too, is kept 7 days more, so what is deleted is in some copy for up to 14 days. The last backup that holds any of these messages runs out on 8 January 2027. The disk can keep traces in its free space until that space is used again. So "nobody at TheCord can read what was written before the encryption" is not true of every backup until 8 January 2027.

**The code.** The app has no route, screen or search for a readable message, and nothing in it writes one, so none can be stored again. A server's owner has nothing to switch or delete by hand any more. For a server whose owner had its old messages deleted, the settings go on saying when, and until when the backups hold them (`toCutoverStatus` in `src/lib/legacy-cutover.ts`).

**The database.** The tables that held the messages (`Message`, `DirectMessage`, `Reaction`, `Mention` and `MessageEdit`) are dropped, and so are the columns that pointed at them. The migration that did it locks the tables and counts them first, and drops nothing if it finds a single row.

## The names

How the names of a server and its channels are sealed is on [the design page](design.md#the-names-of-a-server-and-its-channels), and so is [how a person's new device gets their history](design.md#history-on-a-persons-own-new-device).
