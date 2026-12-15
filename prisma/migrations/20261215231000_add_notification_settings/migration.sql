-- Notification settings: what each member wants to hear of a channel or of a whole server (all messages, mentions only,
-- or nothing), kept on the server so it follows the person to another device or browser.
--
-- Additive, so a deploy that applies it before the container swap leaves the running version exactly as it was: a new
-- enum and a new, empty table. No row of an existing table is changed, and no row means "all messages", the behaviour
-- before this table.

SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "NotificationLevel" AS ENUM ('ALL', 'MENTIONS', 'MUTED');

-- CreateTable
CREATE TABLE "NotificationSetting" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "channelId" TEXT,
    "level" "NotificationLevel" NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NotificationSetting_channelId_idx" ON "NotificationSetting"("channelId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationSetting_memberId_channelId_key" ON "NotificationSetting"("memberId", "channelId");

-- A null channel is the member's default for the server, and Postgres counts two nulls as different in the index above:
-- this one keeps it to one default per member.
CREATE UNIQUE INDEX "NotificationSetting_memberId_server_key" ON "NotificationSetting"("memberId") WHERE "channelId" IS NULL;

-- AddForeignKey
ALTER TABLE "NotificationSetting" ADD CONSTRAINT "NotificationSetting_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationSetting" ADD CONSTRAINT "NotificationSetting_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
