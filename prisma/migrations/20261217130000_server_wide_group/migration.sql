-- The one group of a whole server, which carries the messages of its public channels end to end. A server has at most one open group
-- that belongs to no channel; the index keeps two devices that make it at the same moment from making two. No column, table or row
-- changes, so the running version is untouched, and the routes that use it stay off until E2EE_ENABLED is set.
--
-- Safe to run twice: the index is guarded. If it fails, a server has two open groups of its own (a test left one): close the newer one
-- (UPDATE "E2eeGroup" SET "closedAt" = now() WHERE id = ...) and run it again.
--
-- Dry run (read only): servers with more than one open group of their own; expect 0 rows:
--   SELECT "serverId", count(*) FROM "E2eeGroup" WHERE "serverId" IS NOT NULL AND "channelId" IS NULL AND "closedAt" IS NULL GROUP BY 1 HAVING count(*) > 1;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeGroup_serverId_open_key" ON "E2eeGroup"("serverId") WHERE "serverId" IS NOT NULL AND "channelId" IS NULL AND "closedAt" IS NULL;
