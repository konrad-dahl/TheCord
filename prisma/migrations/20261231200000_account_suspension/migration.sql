-- Whoever runs the site can suspend an account that breaks the terms, and lift it again (scripts/suspend-account.mjs,
-- docs/suspending-an-account.md). The state is three columns on "User"; every change to it is a row in "SuspensionEntry",
-- which stays when the account is deleted, with no link to it. The person's own security log gets two kinds. An account that is
-- deleted while it is suspended leaves a row in "SuspensionAfterDeletion" until the suspension ends.
--
-- Safe on the live database and safe to run twice: three nullable columns with no default, two new tables, a new type and two
-- values of an existing type. No row is rewritten, and the version that is running ignores all of it.
--
-- Way back: the version before this one runs on this schema, and lets a suspended person in. It cannot read a security log
-- that holds one of the two new kinds, so before going back:
--   DELETE FROM "SecurityEvent" WHERE "kind" IN ('ACCOUNT_SUSPENDED', 'ACCOUNT_RESTORED');

-- AlterEnum
ALTER TYPE "SecurityEventKind" ADD VALUE IF NOT EXISTS 'ACCOUNT_SUSPENDED';
ALTER TYPE "SecurityEventKind" ADD VALUE IF NOT EXISTS 'ACCOUNT_RESTORED';

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "SuspensionAction" AS ENUM ('SUSPENDED', 'LIFTED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "suspendedUntil" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "suspensionReason" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "SuspensionEntry" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "action" "SuspensionAction" NOT NULL,
    "reason" TEXT,
    "until" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SuspensionEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SuspensionAfterDeletion" (
    "id" TEXT NOT NULL,
    "clerkIdHash" TEXT NOT NULL,
    "suspendedAt" TIMESTAMP(3) NOT NULL,
    "suspendedUntil" TIMESTAMP(3) NOT NULL,
    "suspensionReason" TEXT,

    CONSTRAINT "SuspensionAfterDeletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SuspensionAfterDeletion_clerkIdHash_key" ON "SuspensionAfterDeletion"("clerkIdHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SuspensionAfterDeletion_suspendedUntil_idx" ON "SuspensionAfterDeletion"("suspendedUntil");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_suspendedAt_idx" ON "User"("suspendedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SuspensionEntry_userId_createdAt_idx" ON "SuspensionEntry"("userId", "createdAt");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "SuspensionEntry" ADD CONSTRAINT "SuspensionEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
