-- A person is a member of a server once. The join action checks for an existing membership and then inserts, and two
-- presses that overlap (two tabs, a replayed request) both pass the check, so without this index the person ends up with
-- two Member rows: listed twice in the member list and counted twice. The index makes the second insert fail, and the
-- action treats that failure as "already a member".
--
-- No column changes and no row changes, so a deploy that applies this before the container swap leaves the running version
-- exactly as it was. It fails only when a pair is already stored twice; the production database was read for that on
-- 2026-12-15 (2 members, 2 distinct pairs).

SET LOCAL lock_timeout = '5s';

-- CreateIndex
CREATE UNIQUE INDEX "Member_userId_serverId_key" ON "Member"("userId", "serverId");
