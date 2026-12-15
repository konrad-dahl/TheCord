-- A channel has its own place in its server's list. The create route reads the last position and inserts the next one, and
-- two creates that overlap both read the same last position and both took it, so their order was undefined. The index makes
-- the second insert fail, and the route reads again and takes the next free position. The reorder route first moves the
-- channels it changes to negative positions and then to their final ones, inside one transaction, so a swap passes the index.
--
-- Rows first: a server that already holds a pair at the same position is renumbered 0, 1, 2, ... in the order the list shows
-- (position, then creation time, then id). A server without a repeat keeps its numbers, gaps from deleted channels included.

SET LOCAL lock_timeout = '5s';

UPDATE "Channel" c
SET "position" = r.n
FROM (
  SELECT id, (ROW_NUMBER() OVER (PARTITION BY "serverId" ORDER BY "position", "createdAt", id) - 1)::int AS n
  FROM "Channel"
  WHERE "serverId" IN (
    SELECT "serverId" FROM "Channel" GROUP BY "serverId", "position" HAVING COUNT(*) > 1
  )
) r
WHERE c.id = r.id AND c."position" <> r.n;

-- CreateIndex
CREATE UNIQUE INDEX "Channel_serverId_position_key" ON "Channel"("serverId", "position");
