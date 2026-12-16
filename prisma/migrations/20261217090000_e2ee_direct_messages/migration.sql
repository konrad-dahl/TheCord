-- End-to-end encrypted direct messages: which group a conversation's messages are in, the group of a person's own devices (where
-- their read markers live), and two columns on Attachment that mark a file as ciphertext. Two new tables and two columns with a
-- default, so the running version is untouched and no existing row changes. Everything stays off until E2EE_ENABLED is set.
--
-- Safe on the live database and safe to run twice: every create is guarded, nothing is dropped, renamed or rewritten.
--
-- Dry run (read only): neither table exists yet, and the columns are not on Attachment:
--   SELECT count(*) FROM information_schema.tables WHERE table_name IN ('E2eeDirect', 'E2eeSelfGroup');  -- expect 0 before, 2 after
--   SELECT count(*) FROM information_schema.columns WHERE table_name = 'Attachment' AND column_name IN ('e2ee', 'e2eeSentAt');  -- expect 0 before, 2 after

-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN IF NOT EXISTS "e2ee" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Attachment" ADD COLUMN IF NOT EXISTS "e2eeSentAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeDirect" (
    "conversationId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeDirect_pkey" PRIMARY KEY ("conversationId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeSelfGroup" (
    "userId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeSelfGroup_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeDirect_groupId_key" ON "E2eeDirect"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeSelfGroup_groupId_key" ON "E2eeSelfGroup"("groupId");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "E2eeDirect" ADD CONSTRAINT "E2eeDirect_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "E2eeDirect" ADD CONSTRAINT "E2eeDirect_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "E2eeSelfGroup" ADD CONSTRAINT "E2eeSelfGroup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "E2eeSelfGroup" ADD CONSTRAINT "E2eeSelfGroup_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
