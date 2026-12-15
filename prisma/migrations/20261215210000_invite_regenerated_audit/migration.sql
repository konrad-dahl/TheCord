-- Replacing a server's invite link is a moderation action with an entry of its own in the audit log. The entry has no
-- target and no reason: the link belongs to the server and not to a person. Adding a value changes no row.

ALTER TYPE "ModerationAction" ADD VALUE 'INVITE_REGENERATED';
