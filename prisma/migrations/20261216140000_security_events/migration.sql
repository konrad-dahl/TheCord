-- The log of what happened to a person's own account (a sign-in from a new browser, a second factor or a passkey added or
-- removed, backup codes made, a session ended, a step-up used), and the column that holds what the last sign-in saw of the
-- person's sign-in methods, so the next one can tell what changed. One new type, one new table and one nullable column with
-- no default: no existing row is rewritten and the version that is running ignores all three, so a deploy that applies this
-- before the container swap leaves it exactly as it was. Run twice it changes nothing more.

-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "SecurityEventKind" AS ENUM ('SIGN_IN_NEW_BROWSER', 'SECOND_FACTOR_ADDED', 'SECOND_FACTOR_REMOVED', 'PASSKEY_ADDED', 'PASSKEY_REMOVED', 'BACKUP_CODES_REGENERATED', 'SESSION_ENDED', 'STEP_UP_USED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "securityState" JSONB;

-- CreateTable
CREATE TABLE IF NOT EXISTS "SecurityEvent" (
    "id" TEXT NOT NULL,
    "kind" "SecurityEventKind" NOT NULL,
    "detail" TEXT,
    "browserHash" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SecurityEvent_userId_createdAt_idx" ON "SecurityEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SecurityEvent_userId_browserHash_idx" ON "SecurityEvent"("userId", "browserHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SecurityEvent_createdAt_idx" ON "SecurityEvent"("createdAt");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "SecurityEvent" ADD CONSTRAINT "SecurityEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
