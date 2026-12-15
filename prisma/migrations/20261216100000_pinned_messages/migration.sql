-- A message can be pinned to its channel by an owner or a moderator. pinnedAt is the time it was pinned and null for a message
-- that is not; the index serves the list of a channel's pins (newest pin first) and the count that holds a channel to 50.
-- Pinning and unpinning each leave an entry in the audit log, so the action type gets two values.
--
-- Adding a nullable column, an index and two enum values changes no row, so a deploy that applies this before the
-- container swap leaves the running version exactly as it was.

ALTER TYPE "ModerationAction" ADD VALUE 'PIN';
ALTER TYPE "ModerationAction" ADD VALUE 'UNPIN';

ALTER TABLE "Message" ADD COLUMN "pinnedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Message_channelId_pinnedAt_idx" ON "Message"("channelId", "pinnedAt");
