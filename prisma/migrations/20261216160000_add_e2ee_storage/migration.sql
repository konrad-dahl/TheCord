-- End-to-end encryption storage (MLS, RFC 9420): the server keeps key packages, device certificates, groups, commits, welcomes,
-- messages, blobs, pending joins and a key log, all as opaque bytes, and no column holds readable text, a name or a message type.
-- Ten new tables, no new enum and no change to any existing table: the foreign keys point at User and Server and add nothing to
-- them, so the running version is untouched and the routes under /api/e2ee stay off until E2EE_ENABLED is set.
--
-- Safe on the live database and safe to run twice: every create is guarded, nothing is dropped, renamed or rewritten.
-- Deleting a person or a server deletes what hangs off them.
--
-- Dry run (read only): the tables must not exist yet, and no row can have been written before the code that writes them shipped:
--   SELECT count(*) FROM information_schema.tables WHERE table_name LIKE E2ee%;      -- expect 0 before, 10 after

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "certificate" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "E2eeDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeKeyPackage" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "ref" BYTEA NOT NULL,
    "keyPackage" BYTEA NOT NULL,
    "lastResort" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeKeyPackage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeGroup" (
    "id" TEXT NOT NULL,
    "serverId" TEXT,
    "epoch" BIGINT NOT NULL DEFAULT 0,
    "nextSeq" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeGroupMember" (
    "groupId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedEpoch" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeGroupMember_pkey" PRIMARY KEY ("groupId","deviceId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeCommit" (
    "groupId" TEXT NOT NULL,
    "epoch" BIGINT NOT NULL,
    "commit" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeCommit_pkey" PRIMARY KEY ("groupId","epoch")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeWelcome" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "epoch" BIGINT NOT NULL,
    "welcome" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeWelcome_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeMessage" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "seq" BIGINT NOT NULL,
    "epoch" BIGINT NOT NULL,
    "clientId" TEXT NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeBlob" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeBlob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eePendingJoin" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eePendingJoin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeKeyLogEntry" (
    "seq" BIGSERIAL NOT NULL,
    "userId" TEXT NOT NULL,
    "prevHash" BYTEA NOT NULL,
    "entry" BYTEA NOT NULL,
    "hash" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "E2eeKeyLogEntry_pkey" PRIMARY KEY ("seq")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeDevice_userId_idx" ON "E2eeDevice"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeKeyPackage_ref_key" ON "E2eeKeyPackage"("ref");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeKeyPackage_deviceId_claimedAt_idx" ON "E2eeKeyPackage"("deviceId", "claimedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeGroup_serverId_idx" ON "E2eeGroup"("serverId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeGroupMember_groupId_userId_idx" ON "E2eeGroupMember"("groupId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeGroupMember_deviceId_idx" ON "E2eeGroupMember"("deviceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeWelcome_deviceId_createdAt_idx" ON "E2eeWelcome"("deviceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeWelcome_groupId_deviceId_epoch_key" ON "E2eeWelcome"("groupId", "deviceId", "epoch");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeMessage_groupId_seq_key" ON "E2eeMessage"("groupId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeMessage_groupId_clientId_key" ON "E2eeMessage"("groupId", "clientId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeBlob_groupId_idx" ON "E2eeBlob"("groupId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeBlob_userId_idx" ON "E2eeBlob"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eePendingJoin_groupId_deviceId_key" ON "E2eePendingJoin"("groupId", "deviceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeKeyLogEntry_userId_seq_idx" ON "E2eeKeyLogEntry"("userId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeKeyLogEntry_userId_prevHash_key" ON "E2eeKeyLogEntry"("userId", "prevHash");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeDevice" ADD CONSTRAINT "E2eeDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeKeyPackage" ADD CONSTRAINT "E2eeKeyPackage_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "E2eeDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeGroup" ADD CONSTRAINT "E2eeGroup_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeGroupMember" ADD CONSTRAINT "E2eeGroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeGroupMember" ADD CONSTRAINT "E2eeGroupMember_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "E2eeDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeCommit" ADD CONSTRAINT "E2eeCommit_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeWelcome" ADD CONSTRAINT "E2eeWelcome_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeWelcome" ADD CONSTRAINT "E2eeWelcome_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "E2eeDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeMessage" ADD CONSTRAINT "E2eeMessage_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeBlob" ADD CONSTRAINT "E2eeBlob_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeBlob" ADD CONSTRAINT "E2eeBlob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eePendingJoin" ADD CONSTRAINT "E2eePendingJoin_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "E2eeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eePendingJoin" ADD CONSTRAINT "E2eePendingJoin_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "E2eeDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "E2eeKeyLogEntry" ADD CONSTRAINT "E2eeKeyLogEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;


-- Size rules the routes also check (src/lib/e2ee-server/limits.ts), kept in the table so a later route cannot go past them
DO $$ BEGIN
    ALTER TABLE "E2eeBlob" ADD CONSTRAINT "E2eeBlob_size_range" CHECK ("size" >= 0 AND "size" <= 983040 AND octet_length("data") = "size");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "E2eeGroup" ADD CONSTRAINT "E2eeGroup_epoch_not_negative" CHECK ("epoch" >= 0 AND "nextSeq" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "E2eeKeyLogEntry" ADD CONSTRAINT "E2eeKeyLogEntry_hash_length" CHECK (octet_length("hash") = 32 AND octet_length("prevHash") = 32);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
