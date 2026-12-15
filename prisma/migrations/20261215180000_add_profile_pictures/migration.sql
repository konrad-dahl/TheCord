-- Profile pictures, server icons, server descriptions and channel topics. Only nullable columns are added to tables that
-- exist (two of them with a unique index), and no row changes, so a deploy that applies this before the container swap
-- leaves the running version exactly as it was: it never reads or writes the new columns.
--
-- A picture is a file under UPLOADS_DIR named by its id (User.avatarId, Server.iconId); the type is one of the four inline
-- image types and the size is at most 2 MB. The three columns of a picture are all set or all null: the set branch names
-- each column IS NOT NULL, because a CHECK that evaluates to NULL passes and an id with no type would slip through. The
-- files are removed by the routes that delete an account or a server (they read the ids before the row goes), and by the
-- routes that replace or remove a picture.

SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "avatarId" TEXT,
ADD COLUMN     "avatarSize" INTEGER,
ADD COLUMN     "avatarType" TEXT,
ADD CONSTRAINT "User_avatar_together" CHECK (
    ("avatarId" IS NULL AND "avatarType" IS NULL AND "avatarSize" IS NULL)
    OR ("avatarId" IS NOT NULL AND "avatarType" IS NOT NULL AND "avatarSize" IS NOT NULL
        AND "avatarType" IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')
        AND "avatarSize" > 0 AND "avatarSize" <= 2097152)
);

-- AlterTable
ALTER TABLE "Server" ADD COLUMN     "description" TEXT,
ADD COLUMN     "iconId" TEXT,
ADD COLUMN     "iconSize" INTEGER,
ADD COLUMN     "iconType" TEXT,
ADD CONSTRAINT "Server_description_length" CHECK ("description" IS NULL OR char_length("description") <= 240),
ADD CONSTRAINT "Server_icon_together" CHECK (
    ("iconId" IS NULL AND "iconType" IS NULL AND "iconSize" IS NULL)
    OR ("iconId" IS NOT NULL AND "iconType" IS NOT NULL AND "iconSize" IS NOT NULL
        AND "iconType" IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')
        AND "iconSize" > 0 AND "iconSize" <= 2097152)
);

-- AlterTable
ALTER TABLE "Channel" ADD COLUMN     "topic" TEXT,
ADD CONSTRAINT "Channel_topic_length" CHECK ("topic" IS NULL OR char_length("topic") <= 120);

-- CreateIndex
CREATE UNIQUE INDEX "User_avatarId_key" ON "User"("avatarId");

-- CreateIndex
CREATE UNIQUE INDEX "Server_iconId_key" ON "Server"("iconId");
