-- Identity recovery for end-to-end encryption: the secret-storage blob of a person's identity (sealed in the browser under their
-- recovery key, so the server holds bytes it cannot open), the recovery key wrapped under a passkey's PRF output, and the
-- requests by which a new device asks an existing one to certify it. Three new tables, no new enum and no change to any existing
-- table: the foreign keys point at User and Passkey and add nothing to them, so the running version is untouched, and the routes
-- stay off until E2EE_ENABLED is set.
--
-- Safe on the live database and safe to run twice: every create is guarded, nothing is dropped, renamed or rewritten.
-- Deleting a person (or a passkey, for its wrap) deletes what hangs off them.
--
-- Dry run (read only): the tables must not exist yet, and no row can have been written before the code that writes them shipped:
--   SELECT count(*) FROM information_schema.tables WHERE table_name IN ('E2eeRecovery', 'E2eeRecoveryPasskey', 'E2eeEnrolment');  -- expect 0 before, 3 after

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeRecovery" (
    "userId" TEXT NOT NULL,
    "blob" BYTEA NOT NULL,
    "verifier" BYTEA NOT NULL,
    "acknowledgedAt" TIMESTAMP(3) NOT NULL,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeRecovery_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeRecoveryPasskey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "passkeyId" TEXT NOT NULL,
    "wrap" BYTEA NOT NULL,
    "verifier" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeRecoveryPasskey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeEnrolment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "request" BYTEA NOT NULL,
    "answer" BYTEA,
    "approvedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeEnrolment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeRecoveryPasskey_userId_passkeyId_key" ON "E2eeRecoveryPasskey"("userId", "passkeyId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeEnrolment_userId_idx" ON "E2eeEnrolment"("userId");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeRecovery" ADD CONSTRAINT "E2eeRecovery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeRecoveryPasskey" ADD CONSTRAINT "E2eeRecoveryPasskey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeRecoveryPasskey" ADD CONSTRAINT "E2eeRecoveryPasskey_passkeyId_fkey" FOREIGN KEY ("passkeyId") REFERENCES "Passkey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeEnrolment" ADD CONSTRAINT "E2eeEnrolment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
