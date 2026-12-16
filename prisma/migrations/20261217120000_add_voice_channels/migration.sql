-- Voice channels: a channel has a kind, and a person can be in one voice channel at a time.
--
-- Additive only: a new enum, two new columns with defaults (every channel that exists stays a text channel, no member is
-- muted) and one new table, so the version that is running keeps working until the container is swapped.

SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "ChannelKind" AS ENUM ('TEXT', 'VOICE');

-- AlterTable
ALTER TABLE "Channel" ADD COLUMN "kind" "ChannelKind" NOT NULL DEFAULT 'TEXT';

-- AlterTable
ALTER TABLE "Member" ADD COLUMN "voiceMuted" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "VoiceParticipant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "muted" BOOLEAN NOT NULL DEFAULT false,
    "deafened" BOOLEAN NOT NULL DEFAULT false,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoiceParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VoiceParticipant_userId_key" ON "VoiceParticipant"("userId");

-- CreateIndex
CREATE INDEX "VoiceParticipant_channelId_idx" ON "VoiceParticipant"("channelId");

-- AddForeignKey
ALTER TABLE "VoiceParticipant" ADD CONSTRAINT "VoiceParticipant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoiceParticipant" ADD CONSTRAINT "VoiceParticipant_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
