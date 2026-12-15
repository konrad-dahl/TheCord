-- A message keeps the account that wrote it. Message.memberId is set to null when the membership is removed (a kick or a
-- ban), and the chat then showed the person's messages as "Deleted user": moderators lost the record of who wrote what,
-- and a person who was removed erased their own authorship. authorUserId points at the account instead, and only deleting
-- the account sets it to null, so that still anonymises the messages.
--
-- Safe to run before the container swap: one nullable column and an index are added, nothing the running version reads
-- or writes changes, and the version that runs on it simply leaves the column empty. A message it writes in the meantime
-- gets the column from the trigger below, so none is left without an author for the new version to find.
--
-- Messages already written by a person who has been removed (memberId is null and the membership is gone) cannot be
-- traced back to an account; they stay null and read "Deleted user", as before.

SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "authorUserId" TEXT;

-- A message inserted with a member and no author takes the member's account. The running version (which does not know the
-- column) and any writer that forgets it are covered; the routes of this version set the column themselves.
CREATE FUNCTION "message_author_from_member"() RETURNS trigger AS $$
BEGIN
  IF NEW."authorUserId" IS NULL AND NEW."memberId" IS NOT NULL THEN
    SELECT "userId" INTO NEW."authorUserId" FROM "Member" WHERE id = NEW."memberId";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Message_author_from_member"
  BEFORE INSERT ON "Message"
  FOR EACH ROW EXECUTE FUNCTION "message_author_from_member"();

-- The messages that exist take their author from the membership they still point at
UPDATE "Message" SET "authorUserId" = "Member"."userId"
FROM "Member"
WHERE "Message"."memberId" = "Member".id AND "Message"."authorUserId" IS NULL;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "Message_authorUserId_idx" ON "Message"("authorUserId");
