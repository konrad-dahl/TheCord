-- An encrypted group goes with what it belongs to. Three things:
--
--  1. The group of a private channel was let loose when the channel was deleted (ON DELETE SET NULL), which made it a second
--     open group of its server: the unique index refused and the delete failed. It is deleted with the channel now, and the
--     database takes its commits, messages and blobs along.
--  2. A group closed when its channel stopped being private keeps the channel's id in `closedChannelId`, so it goes with the
--     channel too. Groups closed before this carry no id and stay until their server is deleted.
--  3. The groups that earlier deletes of accounts left behind are deleted: no server, no conversation, nobody's own devices and
--     no device in them, so nobody could read them or ever fetch them.
--
-- The running version carries on against it: a nullable column, one constraint replaced, and rows no route can reach.
-- Safe to run twice: the column, the index and the new constraint are guarded, the old constraint is dropped only if there.
--
-- Dry run (read only), the groups step 3 deletes:
--   SELECT count(*) FROM "E2eeGroup" g WHERE g."serverId" IS NULL
--     AND NOT EXISTS (SELECT 1 FROM "E2eeDirect" d WHERE d."groupId" = g."id")
--     AND NOT EXISTS (SELECT 1 FROM "E2eeSelfGroup" s WHERE s."groupId" = g."id")
--     AND NOT EXISTS (SELECT 1 FROM "E2eeGroupMember" m WHERE m."groupId" = g."id");

SET LOCAL lock_timeout = '5s';

ALTER TABLE "E2eeGroup" ADD COLUMN IF NOT EXISTS "closedChannelId" TEXT;

CREATE INDEX IF NOT EXISTS "E2eeGroup_closedChannelId_idx" ON "E2eeGroup"("closedChannelId");

ALTER TABLE "E2eeGroup" DROP CONSTRAINT IF EXISTS "E2eeGroup_channelId_fkey";
ALTER TABLE "E2eeGroup" ADD CONSTRAINT "E2eeGroup_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$ BEGIN
  ALTER TABLE "E2eeGroup" ADD CONSTRAINT "E2eeGroup_closedChannelId_fkey" FOREIGN KEY ("closedChannelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DELETE FROM "E2eeGroup" g WHERE g."serverId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "E2eeDirect" d WHERE d."groupId" = g."id")
  AND NOT EXISTS (SELECT 1 FROM "E2eeSelfGroup" s WHERE s."groupId" = g."id")
  AND NOT EXISTS (SELECT 1 FROM "E2eeGroupMember" m WHERE m."groupId" = g."id");
