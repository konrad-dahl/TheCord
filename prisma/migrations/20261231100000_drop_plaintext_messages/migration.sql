-- Drops everything the readable messages of the time before the encryption were stored in: the tables Message, DirectMessage,
-- MessageEdit, Reaction and Mention with their indexes and keys, the search column among them, the columns of Attachment and Report
-- that pointed at them or held a name or a text, and the trigger, the function and the enum only they used. The app has neither read nor
-- written any of it since the release before this one, which has to be the one that is running when this is applied.
--
-- It drops nothing that holds something. The tables are locked first and then looked at, in the same transaction, so a row written
-- meanwhile is either seen or refused. One row anywhere stops the migration with an error and leaves the database as it was.
SET LOCAL lock_timeout = '5s';

LOCK TABLE "Message", "DirectMessage", "MessageEdit", "Reaction", "Mention", "Attachment", "Report" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  held text;
BEGIN
  SELECT string_agg(what || ': ' || n, ', ') INTO held
  FROM (
    SELECT 'Message' AS what, count(*) AS n FROM "Message"
    UNION ALL SELECT 'DirectMessage', count(*) FROM "DirectMessage"
    UNION ALL SELECT 'MessageEdit', count(*) FROM "MessageEdit"
    UNION ALL SELECT 'Reaction', count(*) FROM "Reaction"
    UNION ALL SELECT 'Mention', count(*) FROM "Mention"
    UNION ALL SELECT 'Attachment that is not ciphertext or is on an old message', count(*) FROM "Attachment"
      WHERE NOT "e2ee" OR "messageId" IS NOT NULL OR "directMessageId" IS NOT NULL
         OR "fileName" <> 'encrypted' OR "contentType" <> 'application/octet-stream'
    UNION ALL SELECT 'Report with a readable text or an old message', count(*) FROM "Report"
      WHERE "targetText" IS NOT NULL OR "targetMessageId" IS NOT NULL OR "targetDirectMessageId" IS NOT NULL
  ) AS counts
  WHERE n > 0;

  IF held IS NOT NULL THEN
    RAISE EXCEPTION 'Nothing was dropped: readable rows are left (%)', held;
  END IF;
END
$$;

-- Attachment stays, for the encrypted files. Its links to the old messages go with their keys, indexes and check.
ALTER TABLE "Attachment" DROP CONSTRAINT "Attachment_message_in_place";
ALTER TABLE "Attachment" DROP CONSTRAINT "Attachment_messageId_fkey";
ALTER TABLE "Attachment" DROP CONSTRAINT "Attachment_directMessageId_fkey";
DROP INDEX "Attachment_messageId_idx";
DROP INDEX "Attachment_directMessageId_idx";
ALTER TABLE "Attachment"
  DROP COLUMN "messageId",
  DROP COLUMN "directMessageId",
  DROP COLUMN "fileName",
  DROP COLUMN "contentType";

-- Report stays: a report of a message holds the evidence its reporter's device sent.
ALTER TABLE "Report" DROP CONSTRAINT "Report_one_message";
ALTER TABLE "Report" DROP CONSTRAINT "Report_target_text_length";
ALTER TABLE "Report" DROP CONSTRAINT "Report_targetMessageId_fkey";
ALTER TABLE "Report" DROP CONSTRAINT "Report_targetDirectMessageId_fkey";
DROP INDEX "Report_targetMessageId_idx";
DROP INDEX "Report_targetDirectMessageId_idx";
ALTER TABLE "Report"
  DROP COLUMN "targetMessageId",
  DROP COLUMN "targetDirectMessageId",
  DROP COLUMN "targetText";

DROP TRIGGER "Message_author_from_member" ON "Message";
DROP TABLE "MessageEdit";
DROP TABLE "Reaction";
DROP TABLE "Mention";
DROP TABLE "Message";
DROP TABLE "DirectMessage";
DROP FUNCTION "message_author_from_member"();
DROP TYPE "MessageStatus";
