-- Terms acceptance: which version of the terms a person accepted, and when. Both columns are nullable and stay null
-- for every existing account, so everyone accepts once, people from before the gate included.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "termsAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "termsVersion" TEXT;
