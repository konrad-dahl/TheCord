// A person's own messages stand in the same column as everyone's: same markup around the avatar and name, a quiet
// "You" tag as the only mark, and no right-aligned rule in the stylesheet.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import MessageList from "@/components/chat/MessageList";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bob = { id: "bob", name: "Bob" };
const ann = { id: "ann", name: "Ann" };
const names = new Map([[bob.id, bob.name], [ann.id, ann.name]]);

const make = (id: string, user: { id: string; name: string }, n: number): ClientMessage => ({
  id,
  clientId: `client-${id}`,
  content: `text ${id}`,
  sentAt: new Date(Date.UTC(2026, 11, 14, 10, n, 0)).toISOString(),
  sequence: n,
  status: "SENT",
  serverId: "s1",
  channelId: "c1",
  member: { id: `member-${user.id}`, role: "GUEST", user } as never,
  replyToId: null,
  replyTo: null,
  replyToDeleted: false,
  editedAt: null,
  reactions: [],
});

function Harness() {
  const [messages, setMessages] = useState([make("m1", ann, 1), make("m2", bob, 2)]);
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
      currentMember={{ id: "member-bob", role: "GUEST" as never, user: bob }}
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
const shape = (el: Element) => [...el.querySelectorAll(".message-avatar, .message-author, .message-timestamp")].map((n) => n.className);

describe("own and other messages", () => {
  it("share the structure of avatar, name and time, and own gets the tag in English", async () => {
    await render("en");
    expect(row("m2").classList.contains("message-own")).toBe(true);
    expect(row("m1").classList.contains("message-other")).toBe(true);
    expect(shape(row("m2"))).toEqual(shape(row("m1")));
    expect(row("m2").querySelector(".message-you")?.textContent).toBe("You");
    expect(row("m1").querySelector(".message-you")).toBeNull();
  });

  it("tags own messages 'Du' in Swedish", async () => {
    await render("sv");
    expect(row("m2").querySelector(".message-you")?.textContent).toBe("Du");
  });

  it("keeps the controls on own messages", async () => {
    await render("en");
    await act(async () => void row("m2").dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    await act(async () => void row("m2").dispatchEvent(new MouseEvent("mouseenter")));
    for (const label of ["Edit message", "Delete message", "Reply", "Add reaction"]) {
      expect(row("m2").querySelector(`button[aria-label="${label}"]`), label).not.toBeNull();
    }
  });
});

describe("the stylesheet", () => {
  const css = readFileSync("src/styles/theme.scss", "utf8");
  it("does not push own messages right", () => {
    const block = css.slice(css.indexOf(".message-item {"), css.indexOf(".message-avatar {"));
    expect(block).not.toMatch(/margin-left:\s*auto/);
    expect(block).not.toMatch(/\.message-own[^}]*border-color/);
  });
});
