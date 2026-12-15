-- Invites that expire, can be limited in uses and can need approval, with their secret in the fragment of the address and in
-- a POST body instead of in a path a log holds. Two new tables, one new enum, one new column on Server with a default
-- (false: no server asks for approval until an owner or a moderator says so), and one data step that copies each server's
-- existing invite code into the new table as an invite that works for 14 days more, so a link already shared keeps working
-- for one release and then stops.
--
-- Safe on the live database and safe to run twice: nothing existing is dropped or rewritten (Server.inviteCode stays, and the
-- running version still reads and writes it), and the copy skips a code that is already in the new table. Applied before the
-- container swap it leaves the running version exactly as it was.
--
-- Dry run (read only): how many invites the copy will make, and that no code is longer or shorter than the invite page takes:
--   SELECT count(*) FROM "Server" s WHERE NOT EXISTS (SELECT 1 FROM "Invite" i WHERE i."token" = s."inviteCode");
--   SELECT count(*) FROM "Server" WHERE length("inviteCode") NOT BETWEEN 6 AND 64;      -- expect 0

-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "JoinRequestStatus" AS ENUM ('PENDING', 'REFUSED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AlterTable
ALTER TABLE "Server" ADD COLUMN IF NOT EXISTS "requireApproval" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE IF NOT EXISTS "Invite" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "createdById" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "maxUses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invite_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Invite_maxUses_positive" CHECK ("maxUses" IS NULL OR "maxUses" > 0),
    CONSTRAINT "Invite_uses_not_negative" CHECK ("uses" >= 0)
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "JoinRequest" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "JoinRequestStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JoinRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Invite_token_key" ON "Invite"("token");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Invite_serverId_createdAt_idx" ON "Invite"("serverId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "JoinRequest_serverId_userId_key" ON "JoinRequest"("serverId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "JoinRequest_serverId_status_idx" ON "JoinRequest"("serverId", "status");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "Invite" ADD CONSTRAINT "Invite_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "Invite" ADD CONSTRAINT "Invite_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "JoinRequest" ADD CONSTRAINT "JoinRequest_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "JoinRequest" ADD CONSTRAINT "JoinRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "JoinRequest" ADD CONSTRAINT "JoinRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- The links already shared: each server's code becomes an invite that works for 14 days from now, without a limit of uses, made
-- by the owner. A code already copied (a second run) is skipped. The old link /invite/<code> now sends the visitor on to
-- /invite#<code>, which redeems it like any other.
INSERT INTO "Invite" ("id", "token", "serverId", "createdById", "expiresAt", "createdAt")
SELECT gen_random_uuid()::text, s."inviteCode", s."id", s."ownerId", CURRENT_TIMESTAMP + INTERVAL '14 days', CURRENT_TIMESTAMP
FROM "Server" s
ON CONFLICT ("token") DO NOTHING;
