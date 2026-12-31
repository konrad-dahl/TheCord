-- An uploaded file is ciphertext, and its name and type are inside the encrypted message. The app no longer fills in the two columns
-- that held them, so they get the fixed values it wrote there for an encrypted file. They stay NOT NULL: the version that runs while
-- this is applied, and one that is put back after it, reads them and expects a value in every row.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "Attachment"
  ALTER COLUMN "fileName" SET DEFAULT 'encrypted',
  ALTER COLUMN "contentType" SET DEFAULT 'application/octet-stream';
