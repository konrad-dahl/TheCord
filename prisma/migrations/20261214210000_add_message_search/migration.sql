-- Full-text search over the text of a message. One generated column and one GIN index; no existing value changes.
--
-- The column is computed by the database from "content", so every write keeps it current and no code has to fill it.
-- The 'simple' configuration lowercases words and stems nothing, which suits a server that mixes Swedish and English.
-- The mention tokens (<@userId>) are cut out first so an id never matches a search. The formatting markers (* _ ` ~) are
-- punctuation to the parser and index nothing.
--
-- Adding a stored generated column rewrites the table once, with the table locked. The lock timeout makes the migration
-- give up after five seconds when a long transaction holds the table, so it never queues in front of the chat's own
-- writes; the deploy script then stops before the container swap and the migration is run again.

SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "searchVector" tsvector
  GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, regexp_replace("content", '<@[A-Za-z0-9_-]{1,64}>', ' ', 'g'))) STORED;

-- CreateIndex
CREATE INDEX "Message_searchVector_idx" ON "Message" USING GIN ("searchVector");
