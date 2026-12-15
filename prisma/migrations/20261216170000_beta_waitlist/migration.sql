-- The closed beta's newsletter sign-up: two new tables and nothing else.
--
-- WaitlistSignup: an address, its language, the time and the version of the consent text, one row per address.
-- CallerRateCounter: the counter of RateCounter for a caller with no account, keyed by a hash of the caller's network address.
-- No row, column or constraint of an existing table changes, so a deploy that applies this before the container swap leaves the
-- running version exactly as it was. Safe to run twice.

-- CreateTable
CREATE TABLE IF NOT EXISTS "WaitlistSignup" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "consentVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WaitlistSignup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CallerRateCounter" (
    "callerKey" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "windowStart" BIGINT NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "CallerRateCounter_pkey" PRIMARY KEY ("callerKey","bucket")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "WaitlistSignup_email_key" ON "WaitlistSignup"("email");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CallerRateCounter_windowStart_idx" ON "CallerRateCounter"("windowStart");
