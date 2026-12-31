-- The address in "User"."email" is stored sealed from this version on, and "emailHash" (a keyed hash of the address) is what
-- finds a live account by it. The app seals the rows that are here already, some minutes after it starts (src/lib/address-sealing.ts):
-- the key is the app's and the database never has it.
--
-- Safe on the live database and safe to run twice: one nullable column with no default, which the version that is running
-- ignores. The two indexes on the address go, because a sealed address is different every time and they would guard nothing.
-- Between this file and the end of the sealing two live rows could share an address only if two people with the same verified
-- address at Clerk signed up in those minutes, which Clerk does not allow.
--
-- Way back: the version before this one writes the address as it is again, from Clerk, at each person's next sign-in.
--
-- Read only, afterwards:
--   SELECT count(*) FROM "User" WHERE "email" LIKE '%@%';                                   -- 0 once the sealing has run
--   SELECT count(*) FROM "User" WHERE "emailHash" IS NULL;                                  -- 0 likewise

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "User_emailHash_live_key" ON "User"("emailHash") WHERE "orphanedAt" IS NULL;

-- DropIndex
DROP INDEX IF EXISTS "User_email_live_key";

-- DropIndex
DROP INDEX IF EXISTS "User_email_idx";
