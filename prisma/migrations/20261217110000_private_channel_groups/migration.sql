-- Private channels as end-to-end encrypted groups, the audit action for a change of who reads a channel, and the sealed card
-- of an invite. One new value of an enum and three nullable columns, so the running version is untouched and no existing row
-- changes. The routes that use them stay off until E2EE_ENABLED is set.
--
-- Safe on the live database and safe to run twice: every statement is guarded, nothing is dropped, renamed or rewritten.
--
-- Dry run (read only): none of them exists yet:
--   SELECT count(*) FROM information_schema.columns WHERE (table_name = 'E2eeGroup' AND column_name IN ('channelId', 'closedAt')) OR (table_name = 'Invite' AND column_name = 'preview');  -- expect 0 before, 3 after
--   SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'ModerationAction' AND e.enumlabel = 'CHANNEL_ACCESS';  -- expect 0 before, 1 after

-- AlterEnum
ALTER TYPE "ModerationAction" ADD VALUE IF NOT EXISTS 'CHANNEL_ACCESS';

-- AlterTable
ALTER TABLE "E2eeGroup" ADD COLUMN IF NOT EXISTS "channelId" TEXT;
ALTER TABLE "E2eeGroup" ADD COLUMN IF NOT EXISTS "closedAt" TIMESTAMP(3);
ALTER TABLE "Invite" ADD COLUMN IF NOT EXISTS "preview" BYTEA;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeGroup_channelId_key" ON "E2eeGroup"("channelId");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "E2eeGroup" ADD CONSTRAINT "E2eeGroup_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
