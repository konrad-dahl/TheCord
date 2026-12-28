-- How far each device has fetched each of its groups, so the server can delete commits and messages that every device has passed
-- (src/lib/e2ee-server/prune.ts). Two columns with a default, so the running version is untouched and no row changes. A device that
-- is in a group already starts at 0 and holds everything until it next catches up and says where it is.
--
-- Safe on the live database and safe to run twice.
--
-- Dry run (read only): the columns are not there yet:
--   SELECT count(*) FROM information_schema.columns WHERE table_name = 'E2eeGroupMember' AND column_name IN ('cursorSeq', 'cursorEpoch');  -- expect 0 before, 2 after

SET LOCAL lock_timeout = '5s';

ALTER TABLE "E2eeGroupMember" ADD COLUMN IF NOT EXISTS "cursorSeq" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "E2eeGroupMember" ADD COLUMN IF NOT EXISTS "cursorEpoch" BIGINT NOT NULL DEFAULT 0;
