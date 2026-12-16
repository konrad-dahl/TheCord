-- Reports of end-to-end encrypted direct messages: the reporter's client sends the message as its sender signed it, the server
-- verifies it and keeps the evidence for 90 days and a commitment (a hash) with the report after that. Five nullable columns and
-- one index on Report; no existing row changes and the running version does not read them.
--
-- Safe on the live database and safe to run twice: every statement is guarded, nothing is dropped, renamed or rewritten.
--
-- Dry run (read only): the columns are not on Report yet:
--   SELECT count(*) FROM information_schema.columns WHERE table_name = 'Report' AND column_name IN ('e2eeGroupId', 'e2eeMessageId', 'evidence', 'evidenceExpiresAt', 'commitment');  -- expect 0 before, 5 after

SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "e2eeGroupId" TEXT;
ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "e2eeMessageId" TEXT;
ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "evidence" BYTEA;
ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "evidenceExpiresAt" TIMESTAMP(3);
ALTER TABLE "Report" ADD COLUMN IF NOT EXISTS "commitment" BYTEA;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Report_evidenceExpiresAt_idx" ON "Report"("evidenceExpiresAt");
