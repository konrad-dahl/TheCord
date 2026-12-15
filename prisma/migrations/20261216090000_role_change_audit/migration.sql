-- A promotion or a demotion is a moderation action with an entry of its own in the audit log: the owner is the actor, the
-- member the target, and the new role is kept in a column of the entry. Adding a value and a nullable column changes no row.

ALTER TYPE "ModerationAction" ADD VALUE 'ROLE_CHANGE';

ALTER TABLE "AuditEntry" ADD COLUMN "role" "MemberRole";
