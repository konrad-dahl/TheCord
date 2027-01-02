-- Which join a person's place in a call belongs to: a random id the browser makes when the person presses join. A device that lost
-- its connection is let back in only while the place is still its own, so it does not take a call from the person's other device.
--
-- Safe on the live database and safe to run twice: one nullable column with no default. No row is rewritten, and the version that
-- is running ignores it.
--
-- Way back: the version before this one runs on this schema.

-- AlterTable
ALTER TABLE "VoiceParticipant" ADD COLUMN IF NOT EXISTS "seat" TEXT;
