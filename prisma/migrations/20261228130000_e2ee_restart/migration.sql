-- The owner of a server can restart a broken encrypted group: the group is closed and a new one opens in its place.
-- `restartedAt` tells a group closed this way from one closed when its channel stopped being private, `firstSeq` is the
-- message number the new group goes on from (so numbers never start over on a device that keeps the old messages), and the
-- moderation log gets an entry kind for it.
--
-- The running version carries on against it: a column that may be empty, a column with a default, and an enum value it
-- never writes. No row changes. Safe on the live database and safe to run twice.
--
-- Dry run (read only): the columns are not there yet:
--   SELECT count(*) FROM information_schema.columns WHERE table_name = 'E2eeGroup' AND column_name IN ('restartedAt', 'firstSeq');  -- expect 0 before, 2 after

SET LOCAL lock_timeout = '5s';

ALTER TABLE "E2eeGroup" ADD COLUMN IF NOT EXISTS "restartedAt" TIMESTAMP(3);
ALTER TABLE "E2eeGroup" ADD COLUMN IF NOT EXISTS "firstSeq" BIGINT NOT NULL DEFAULT 0;

ALTER TYPE "ModerationAction" ADD VALUE IF NOT EXISTS 'E2EE_RESTART';
