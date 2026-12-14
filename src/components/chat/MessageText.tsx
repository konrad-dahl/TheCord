import { useMemo } from "react";
import { renderMentions } from "@/lib/mentions";

interface MessageTextProps {
  content: string;
  /** The server's current members: user id to display name. An id outside it shows as the deleted-user label. */
  names: ReadonlyMap<string, string>;
  deletedLabel: string;
  /** The viewer's user id: a mention of them is marked. */
  viewerId: string;
}

/**
 * A message's text with every mention token shown as @Name. The name comes from the public member list and the id is
 * the truth, so two members with the same name stay two people; a person who left reads "@Deleted user". Everything
 * is rendered as text: the token never becomes markup.
 */
export default function MessageText({ content, names, deletedLabel, viewerId }: MessageTextProps) {
  const segments = useMemo(() => renderMentions(content, names, deletedLabel), [content, names, deletedLabel]);
  return (
    <>
      {segments.map((segment, index) =>
        segment.type === "text" ? (
          <span key={index}>{segment.text}</span>
        ) : (
          <span
            key={index}
            className={`mention${segment.userId === viewerId ? " mention-self" : ""}${segment.removed ? " mention-removed" : ""}`}
            data-mention={segment.userId}
          >
            @{segment.name}
          </span>
        ),
      )}
    </>
  );
}
