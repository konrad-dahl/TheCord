-- Four indexes repeat a unique key: each is on the column, or the first column, that a unique index already leads with, so
-- the database has that index for every lookup they served and writes one less on each insert.
--
--   "Message_clientId_idx"           repeats "Message_clientId_key"
--   "Member_userId_idx"              repeats "Member_userId_serverId_key"
--   "Reaction_messageId_idx"         repeats "Reaction_messageId_userId_emoji_key"
--   "TwoFactorBackupCode_userId_idx" repeats "TwoFactorBackupCode_userId_hash_key"
--
-- The running version carries on against it: no query names an index. No row changes. Safe to run twice. Dropping an index
-- locks its table for the moment it takes, and gives up after five seconds rather than queue the app behind it.
--
-- Dry run (read only):
--   SELECT indexname FROM pg_indexes WHERE indexname IN ('Message_clientId_idx', 'Member_userId_idx', 'Reaction_messageId_idx', 'TwoFactorBackupCode_userId_idx');  -- expect 4 before, 0 after

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS "Message_clientId_idx";
DROP INDEX IF EXISTS "Member_userId_idx";
DROP INDEX IF EXISTS "Reaction_messageId_idx";
DROP INDEX IF EXISTS "TwoFactorBackupCode_userId_idx";
