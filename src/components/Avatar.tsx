"use client";

import { useState } from "react";
import Icon from "@/components/Icon";
import { firstGrapheme } from "@/lib/graphemes";
import { pictureUrl } from "@/lib/pictures";
import { tintOf } from "@/lib/tint";

interface AvatarProps {
  /** The name of the person or the server: its first letter is what shows when there is no picture, or the picture does not load. */
  name: string;
  /** The id of the picture (a profile picture or a server icon), or null for none. */
  pictureId?: string | null;
  /** The id of the person or the server: their own colour fills the place while there is no picture. Absent for an account that is gone. */
  tintId?: string | null;
  /** The name is sealed and this device has not opened it: a lock stands where the first letter would be. */
  locked?: boolean;
  /** The classes the circle already carries where it is used (size, background, the place's own class). */
  className?: string;
}

/**
 * A person's profile picture or a server's icon, with the first letter of the name on their own colour as the fallback: no picture
 * is set, or the picture cannot be fetched (the person who set it was removed from the servers they share with the
 * viewer, or the file is gone). The picture is fetched from /api/pictures/[id], which asks whether the viewer may read
 * it. The image is decorative, since the name is always written beside it, so it has no alt text. It is only ever put in
 * as the source of an img element, never as markup.
 */
export default function Avatar({ name, pictureId = null, tintId = null, locked = false, className = "avatar avatar-sm" }: AvatarProps) {
  // The picture that failed to load, so a new one is tried again and the letter shows meanwhile
  const [failedId, setFailedId] = useState<string | null>(null);
  const showPicture = Boolean(pictureId) && failedId !== pictureId;
  const letter = (firstGrapheme(name) || "?").toUpperCase();

  return (
    <span className={`${className}${showPicture ? " has-picture" : tintId ? ` is-tinted ${tintOf(tintId)}` : ""}`} aria-hidden="true">
      {showPicture ? (
        // eslint-disable-next-line @next/next/no-img-element -- an authenticated, private picture: next/image would fetch it without the session
        <img
          key={pictureId}
          src={pictureUrl(pictureId!)}
          alt=""
          className="avatar-image"
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedId(pictureId)}
        />
      ) : locked ? (
        <Icon name="lock" size={14} />
      ) : (
        letter
      )}
    </span>
  );
}
