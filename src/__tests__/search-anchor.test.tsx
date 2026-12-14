// The message list opened at a search hit: it scrolls to the message and highlights it (and not to the newest
// message), lands without travelling over the list when it opened at the hit, and scrolls smoothly when the hit
// was in the list already. A hit that is not in the page that arrives is given up on.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MessageList from "@/components/chat/MessageList";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const alice = { id: "alice", name: "Alice" };

function message(id: string, minute: number): ClientMessage {
  return {
    id,
    clientId: `client-${id}`,
    content: `text of ${id}`,
    sentAt: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
    sequence: 1,
    status: "SENT",
    serverId: "s1",
    channelId: "c1",
    member: { id: "member-alice", role: "GUEST", user: alice },
    replyToId: null,
    replyTo: null,
    replyToDeleted: false,
    editedAt: null,
    reactions: [],
  };
}

const window = [message("a", 1), message("b", 2), message("c", 3)];

function Harness({ initial, anchor }: { initial: ClientMessage[]; anchor: { id: string; n: number } | null }) {
  const [messages, setMessages] = useState(initial);
  const [hasMore, setHasMore] = useState(false);
  return (
    <MessageList
      serverId="s1"
      channelId="c1"
      messages={messages}
      setMessages={setMessages}
      loaded
      hasMoreMessages={hasMore}
      setHasMoreMessages={setHasMore}
      reconnecting={false}
      onRetry={async () => {}}
      lastReadMessageId={null}
      setLastReadMessageId={() => {}}
      currentMember={{ id: "member-bob", role: "GUEST" as never, user: { id: "bob", name: "Bob" } }}
      names={new Map([["alice", "Alice"]])}
      onAtBottomChange={() => {}}
      canPost
      onReply={() => {}}
      replyingToId={null}
      onCancelReply={() => {}}
      anchor={anchor}
    />
  );
}

let container: HTMLDivElement;
let root: Root;
const scrollTo = vi.fn();

const render = (anchor: { id: string; n: number } | null, initial = window) =>
  act(async () =>
    root.render(
      <I18nProvider lang="en">
        <DebugProvider>
          <Harness initial={initial} anchor={anchor} />
        </DebugProvider>
      </I18nProvider>,
    ),
  );
const item = (id: string) => container.querySelector<HTMLElement>(`[data-message-id="${id}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  scrollTo.mockClear();
  HTMLElement.prototype.scrollTo = scrollTo as never;
  if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("a list that opens at an anchor", () => {
  it("highlights the message and scrolls to it, without the scroll to the newest message", async () => {
    await render({ id: "b", n: 1 });
    expect(item("b")!.classList.contains("is-flash")).toBe(true);
    expect(item("a")!.classList.contains("is-flash")).toBe(false);
    // Every scroll that happened was the one to the message: instant, and not to the bottom of the list
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.calls[0][0].behavior).toBe("auto");
  });

  it("drops the highlight after a moment", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await render({ id: "b", n: 1 });
      expect(item("b")!.classList.contains("is-flash")).toBe(true);
      await act(async () => void vi.advanceTimersByTime(2000));
      expect(item("b")!.classList.contains("is-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("scrolls smoothly to a message of the list when asked again, and each new request highlights it again", async () => {
    await render(null);
    scrollTo.mockClear();
    await render({ id: "a", n: 1 });
    expect(item("a")!.classList.contains("is-flash")).toBe(true);
    expect(scrollTo.mock.calls.at(-1)![0].behavior).toBe("smooth");
  });

  it("gives up on an anchor that is not in the list, and goes on as a list does", async () => {
    await render({ id: "missing", n: 1 });
    expect(container.querySelector(".is-flash")).toBeNull();
    expect(item("a")).not.toBeNull();
  });
});
