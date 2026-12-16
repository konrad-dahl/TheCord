-- The cut-over of one server to end-to-end encryption: when the owner switched it (the legacy plaintext is frozen from then on)
-- and when the frozen plaintext was deleted. Two nullable columns and two audit actions; no row changes, and each statement
-- is safe to run twice.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "Server" ADD COLUMN IF NOT EXISTS "e2eeEnabledAt" TIMESTAMP(3);
ALTER TABLE "Server" ADD COLUMN IF NOT EXISTS "legacyPurgedAt" TIMESTAMP(3);

ALTER TYPE "ModerationAction" ADD VALUE IF NOT EXISTS 'E2EE_SWITCH';
ALTER TYPE "ModerationAction" ADD VALUE IF NOT EXISTS 'LEGACY_PURGE';
