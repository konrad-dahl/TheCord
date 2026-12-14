import { Fragment, useMemo, type ReactNode } from "react";
import { mentionsAsText } from "@/lib/mentions";
import { parseMessage, type Inline } from "@/lib/format";

interface MessageTextProps {
  content: string;
  /** The server's current members: user id to display name. An id outside it shows as the deleted-user label. */
  names: ReadonlyMap<string, string>;
  deletedLabel: string;
  /** The viewer's user id: a mention of them is marked. */
  viewerId: string;
}

interface Context {
  names: ReadonlyMap<string, string>;
  deletedLabel: string;
  viewerId: string;
}

/**
 * A message's text: **bold**, *italic*, `inline code`, fenced code blocks and http(s) links, with every mention token
 * shown as @Name. The text goes through `parseMessage` and every node becomes a React element, so nothing is ever
 * inserted as markup: raw HTML in a message shows as the characters typed, and only a parsed http or https address is
 * a link (new tab, `rel="noopener noreferrer nofollow"`). The name of a mention comes from the public member list and
 * the id is the truth, so two members with the same name stay two people; a person who left reads "@Deleted user".
 * Code keeps its text as written; a mention token inside code shows as @Name text, never as a mention.
 */
export default function MessageText({ content, names, deletedLabel, viewerId }: MessageTextProps) {
  const blocks = useMemo(() => parseMessage(content), [content]);
  const context: Context = { names, deletedLabel, viewerId };

  return (
    <>
      {blocks.map((block, index) =>
        block.type === "code" ? (
          <pre key={index} className="message-code-block" data-lang={block.lang ?? undefined}>
            <code>{mentionsAsText(block.text, names, deletedLabel)}</code>
          </pre>
        ) : (
          <div key={index} className="message-run">
            <Nodes nodes={block.children} context={context} />
          </div>
        ),
      )}
    </>
  );
}

function Nodes({ nodes, context }: { nodes: Inline[]; context: Context }): ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
        return <Fragment key={index}>{node.text}</Fragment>;
      case "strong":
        return (
          <strong key={index}>
            <Nodes nodes={node.children} context={context} />
          </strong>
        );
      case "em":
        return (
          <em key={index}>
            <Nodes nodes={node.children} context={context} />
          </em>
        );
      case "code":
        return (
          <code key={index} className="message-inline-code">
            {mentionsAsText(node.text, context.names, context.deletedLabel)}
          </code>
        );
      case "link":
        return (
          <a key={index} href={node.href} target="_blank" rel="noopener noreferrer nofollow" className="message-link">
            {node.text}
          </a>
        );
      case "mention": {
        const name = context.names.get(node.userId);
        return (
          <span
            key={index}
            className={`mention${node.userId === context.viewerId ? " mention-self" : ""}${name === undefined ? " mention-removed" : ""}`}
            data-mention={node.userId}
          >
            @{name ?? context.deletedLabel}
          </span>
        );
      }
    }
  });
}
