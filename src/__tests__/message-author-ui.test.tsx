// A person who was kicked or banned keeps their name on what they wrote: the list shows the author the message carries
// when the membership is gone, and "Deleted user" only when the account is.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import MessageList from "@/components/chat/MessageList";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bob = { id: "bob", name: "Bob", avatarId: null };
const ann = { id: "ann", name: "Ann", avatarId: null };
const names = new Map([[bob.id, bob.name], [ann.id, ann.name]]);

const message = (id: string, n: number, over: Partial<ClientMessage>): ClientMessage => ({
  id,
  clientId: `client-${id}`,
  content: `text ${id}`,
  sentAt: new Date(Date.UTC(2026, 11, 14, 10, n, 0)).toISOString(),
  sequence: n,
  status: "SENT",
  serverId: "s1",
  channelId: "c1",
  member: null,
  replyToId: null,
  replyTo: null,
  replyToDeleted: false,
  editedAt: null,
  reactions: [],
  ...over,
});

const list = [
  message("kicked", 1, { author: bob }),
  message("deleted", 2, { author: null }),
  message("live", 3, { member: { id: "member-ann", role: "GUEST", user: ann }, author: ann }),
];

function Harness() {
  const [messages, setMessages] = useState(list);
  const [more, setMore] = useState(false);
  return (
    <MessageList
      serverId="s1"
      channelId="c1"
      messages={messages}
      setMessages={setMessages}
      loaded
      hasMoreMessages={more}
      setHasMoreMessages={setMore}
      reconnecting={false}
      onRetry={async () => {}}
      lastReadMessageId={null}
      setLastReadMessageId={() => {}}
      currentMember={{ id: "member-ann", role: "GUEST" as never, user: ann }}
      names={names}
      onAtBottomChange={() => {}}
      canPost
      onReply={() => {}}
      replyingToId={null}
      onCancelReply={() => {}}
    />
  );
}

let container: HTMLDivElement;
let root: Root;

async function render(lang: Lang) {
  await act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <DebugProvider>
          <Harness />
        </DebugProvider>
      </I18nProvider>,
    ),
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  HTMLElement.prototype.scrollTo = vi.fn() as never;
  if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (value: string) => value });
  localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const row = (id: string) => container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
const author = (id: string) => row(id).querySelector(".message-author")?.textContent;

describe("the author of a message whose membership is gone", () => {
  it("is named after a kick or a ban, and is \"Deleted user\" only for a deleted account", async () => {
    await render("en");
    expect(author("kicked")).toBe("Bob");
    expect(author("deleted")).toBe("Deleted user");
    expect(author("live")).toBe("Ann");
  });

  it("reads the same in Swedish", async () => {
    await render("sv");
    expect(author("kicked")).toBe("Bob");
    expect(author("deleted")).toBe("Raderad användare");
  });
});
