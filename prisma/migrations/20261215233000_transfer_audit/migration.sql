-- Handing a server over to another member is a moderation action with an entry of its own in the audit log: the actor is
-- the old owner and the target the new one. Adding a value changes no row.

ALTER TYPE "ModerationAction" ADD VALUE 'TRANSFER';
