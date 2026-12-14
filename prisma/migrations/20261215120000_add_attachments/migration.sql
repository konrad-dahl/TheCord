-- Files on messages. One new table and its indexes and foreign keys; no existing table or row changes, so a deploy that
-- applies it before the container swap leaves the running version exactly as it was.
--
-- An Attachment belongs to one place, a channel or a conversation, and is attached to a message of that place once the
-- message is sent. Until then (messageId and directMessageId both null) it is a file waiting in a composer. The rows go
-- with their message, channel, server (through its channels), conversation and uploader; the bytes live on disk under
-- UPLOADS_DIR and are removed by the routes that delete (src/lib/uploads.ts), which read the ids before the delete.

-- CreateTable
CREATE TABLE "Attachment" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploaderId" TEXT NOT NULL,
    "channelId" TEXT,
    "conversationId" TEXT,
    "messageId" TEXT,
    "directMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id"),
    -- Exactly one place: a channel or a conversation, never both and never neither
    CONSTRAINT "Attachment_one_place" CHECK (("channelId" IS NULL) <> ("conversationId" IS NULL)),
    -- A channel message holds files of its channel, a direct message files of its conversation, and no file is on both
    CONSTRAINT "Attachment_message_in_place" CHECK (
        ("messageId" IS NULL OR "channelId" IS NOT NULL)
        AND ("directMessageId" IS NULL OR "conversationId" IS NOT NULL)
        AND ("messageId" IS NULL OR "directMessageId" IS NULL)
    )
);

-- CreateIndex
CREATE INDEX "Attachment_messageId_idx" ON "Attachment"("messageId");

-- CreateIndex
CREATE INDEX "Attachment_directMessageId_idx" ON "Attachment"("directMessageId");

-- CreateIndex
CREATE INDEX "Attachment_uploaderId_idx" ON "Attachment"("uploaderId");

-- CreateIndex
CREATE INDEX "Attachment_channelId_idx" ON "Attachment"("channelId");

-- CreateIndex
CREATE INDEX "Attachment_conversationId_idx" ON "Attachment"("conversationId");

-- CreateIndex
CREATE INDEX "Attachment_createdAt_idx" ON "Attachment"("createdAt");

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_uploaderId_fkey" FOREIGN KEY ("uploaderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_directMessageId_fkey" FOREIGN KEY ("directMessageId") REFERENCES "DirectMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
