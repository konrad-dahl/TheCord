-- Which account made a group that no device has said it stored yet, so that a group left behind by a page that closed half way can be
-- finished or replaced by that account (src/lib/e2ee-server/unfinished.ts). One column that may be empty, so the running version is
-- untouched and no row changes: the groups that exist have no account here.
--
-- Safe on the live database and safe to run twice.
--
-- Dry run (read only): the column is not there yet:
--   SELECT count(*) FROM information_schema.columns WHERE table_name = 'E2eeGroup' AND column_name = 'unstoredById';  -- expect 0 before, 1 after

SET LOCAL lock_timeout = '5s';

ALTER TABLE "E2eeGroup" ADD COLUMN IF NOT EXISTS "unstoredById" TEXT;

CREATE INDEX IF NOT EXISTS "E2eeGroup_unstoredById_idx" ON "E2eeGroup"("unstoredById");

DO $$ BEGIN
  ALTER TABLE "E2eeGroup" ADD CONSTRAINT "E2eeGroup_unstoredById_fkey" FOREIGN KEY ("unstoredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
