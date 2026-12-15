import { isAttachmentId } from "./attachments";
import { isInlineImage } from "./file-type";

/**
 * Profile pictures and server icons: the limits and the shapes the server and the browser share. Nothing here touches the
 * disk or the database (getReadablePicture in src/lib/rbac.ts and src/lib/picture-route.ts do), so the components import it too.
 *
 * A picture is a file stored under UPLOADS_DIR by a random id (the same folder and the same rules as the files on
 * messages, src/lib/uploads.ts). It is its own thing and not an attachment: it belongs to a person or a server, not to a
 * message, and who may read it is its own rule.
 */

/** The biggest picture, in bytes: 2 MB. */
export const MAX_PICTURE_BYTES = 2 * 1024 * 1024;

/** The longest description of a server, in characters. */
export const SERVER_DESCRIPTION_MAX = 240;

/** The longest topic of a channel, in characters. */
export const CHANNEL_TOPIC_MAX = 120;

/** The error text for a picture over the limit; the Swedish text is in the dictionary's error list. */
export const PICTURE_TOO_LARGE = "The picture is larger than 2 MB";
/** The error text for a file that is not one of the four image types. */
export const PICTURE_WRONG_TYPE = "The picture must be a png, jpeg, gif or webp image";
/** The error text for an upload with no bytes. */
export const PICTURE_EMPTY = "The picture is empty";

/** The picture types: the four a browser shows inline, found from the file's bytes and never from what the client says. */
export function isPictureType(type: string): boolean {
  return isInlineImage(type);
}

/** An id as the server makes it (a UUID): the only shape the routes accept before they build a path from it. */
export function isPictureId(value: string): boolean {
  return isAttachmentId(value);
}

/** Where a picture is fetched. */
export function pictureUrl(id: string): string {
  return `/api/pictures/${id}`;
}

/** What the file input of the settings offers: the four types, so the file dialog hides the rest. */
export const PICTURE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";
