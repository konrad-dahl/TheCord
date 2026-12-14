-- Text channels: a server holds channels, and every message belongs to one.
--
-- Written by hand because Prisma cannot fill a new NOT NULL column for rows that already exist. The steps run in this
-- order inside the one transaction a multi-statement migration gets, so a failure anywhere (a message left without a
-- channel makes SET NOT NULL fail) rolls everything back and the deploy stops before the container is swapped:
--   1. create the Channel table,
--   2. give every existing server a channel named general at position 0,
--   3. add Message.channelId as nullable, and point every existing message at its server's general,
--   4. only then make channelId NOT NULL, and add its foreign key and its index.
-- The names of the constraints and indexes are the ones Prisma generates, so the schema and the database stay in step.

-- CreateTable
CREATE TABLE "Channel" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "serverId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Channel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Channel_serverId_name_key" ON "Channel"("serverId", "name");

-- AddForeignKey
ALTER TABLE "Channel" ADD CONSTRAINT "Channel_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every existing server gets a channel named general.
INSERT INTO "Channel" ("id", "name", "position", "serverId")
SELECT gen_random_uuid()::text, 'general', 0, "id"
FROM "Server";

-- AlterTable: nullable for now, so the rows that exist are accepted.
ALTER TABLE "Message" ADD COLUMN "channelId" TEXT;

-- Every existing message moves into the general channel of its server.
UPDATE "Message"
SET "channelId" = "Channel"."id"
FROM "Channel"
WHERE "Channel"."serverId" = "Message"."serverId"
  AND "Channel"."name" = 'general';

-- No message is left without a channel; this fails (and rolls the migration back) if one is.
ALTER TABLE "Message" ALTER COLUMN "channelId" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "Message_channelId_sequence_idx" ON "Message"("channelId", "sequence");
