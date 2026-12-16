-- The names of a server and of its channels, sealed in the browsers of its members, for a server on end-to-end encryption. Two nullable
-- byte columns; no row changes, and each statement is safe to run twice.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "Server" ADD COLUMN IF NOT EXISTS "nameSealed" BYTEA;
ALTER TABLE "Channel" ADD COLUMN IF NOT EXISTS "nameSealed" BYTEA;
