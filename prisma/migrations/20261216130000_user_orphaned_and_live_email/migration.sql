-- An account belongs to its Clerk user id and not to an email address. When a Clerk user is gone and a new Clerk user has the
-- same address, the old row is flagged orphaned (orphanedAt) and the new user gets a row of their own, so the address can
-- appear on two rows, one live and the rest orphaned.
--
-- Safe on the live database and safe to run twice: one nullable column with no default (no row is rewritten, and the
-- version that is running ignores it), and the unique index on the address is replaced by one that holds for the live
-- rows only. The new index is made before the old one is dropped, so the address is never left unguarded, and it covers
-- fewer rows than the old one did, so it cannot fail on data the old one accepted. No row is changed: no account is
-- flagged by this file, the sign-in flags one when it meets the case.
--
-- Dry run (read only; nothing here is expected to differ from zero):
--   SELECT count(*) FROM "User" WHERE "orphanedAt" IS NOT NULL;                     -- 0 before, the orphans after
--   SELECT "email", count(*) FROM "User" GROUP BY "email" HAVING count(*) > 1;      -- 0 rows: the old index held already
--   SELECT CASE WHEN "azureId" LIKE 'user\_%' THEN 'clerk' WHEN "azureId" LIKE 'mock-%' THEN 'demo' ELSE 'before-clerk' END AS kind,
--          count(*) FROM "User" GROUP BY 1;                                         -- the 'before-clerk' rows may still be claimed once by verified email

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "orphanedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "User_email_live_key" ON "User"("email") WHERE "orphanedAt" IS NULL;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_email_idx" ON "User"("email");

-- DropIndex
DROP INDEX IF EXISTS "User_email_key";
