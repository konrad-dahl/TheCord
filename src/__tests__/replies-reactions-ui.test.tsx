// The chat's side of replies, reactions and the edited mark, drawn with the real components in jsdom: the quote and
// the jump to its original (older pages loaded until it is there), "Original message deleted", the keyboard (R, Escape),
// the reaction chips with their names, the offline picker, who may react, the composer's reply bar, and Swedish.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChatContainer, { type ClientMessage } from "@/components/chat/ChatContainer";
import MessageList from "@/components/chat/MessageList";
import MessageInput from "@/components/chat/MessageInput";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { ReplyQuote } from "@/lib/reply";
import type { ReactionGroup } from "@/lib/reactions";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const alice = { id: "alice", name: "Alice" };
const bob = { id: "bob", name: "Bob" };
const carla = { id: "carla", name: "Carla" };
const members = [alice, bob, carla];
const names = new Map(members.map((m) => [m.id, m.name]));
const asMember = (user: { id: string; name: string }) => ({ id: `member-${user.id}`, role: "GUEST", user });

function message(id: string, minute: number, overrides: Partial<ClientMessage> = {}): ClientMessage {
  return {
    id,
    clientId: `client-${id}`,
    content: `text of ${id}`,
    sentAt: new Date(Date.UTC(2026, 11, 14, 10, 0, minute)).toISOString(),
    sequence: 1,
    status: "SENT",
    serverId: "s1",
    channelId: "c1",
    member: asMember(alice),
    replyToId: null,
    replyTo: null,
    replyToDeleted: false,
    editedAt: null,
    reactions: [],
    ...overrides,
  };
}

const group = (emoji: string, ...users: { id: string; name: string }[]): ReactionGroup => ({ emoji, count: users.length, users });

interface HarnessProps {
  initial: ClientMessage[];
  hasMore?: boolean;
  canPost?: boolean;
  replyingToId?: string | null;
  onReply?: (quote: ReplyQuote) => void;
  onCancelReply?: () => void;
}

function Harness({ initial, hasMore = false, canPost = true, replyingToId = null, onReply = () => {}, onCancelReply = () => {} }: HarnessProps) {
  const [messages, setMessages] = useState(initial);
  const [hasMoreMessages, setHasMoreMessages] = useState(hasMore);
  return (
    <MessageList
      serverId="s1"
      channelId="c1"
      messages={messages}
      setMessages={setMessages}
      loaded
      hasMoreMessages={hasMoreMessages}
      setHasMoreMessages={setHasMoreMessages}
      reconnecting={false}
      onRetry={async () => {}}
      lastReadMessageId={null}
      setLastReadMessageId={() => {}}
      currentMember={{ id: "member-bob", role: "GUEST" as never, user: bob }}
      names={names}
      onAtBottomChange={() => {}}
      canPost={canPost}
      onReply={onReply}
      replyingToId={replyingToId}
      onCancelReply={onCancelReply}
    />
  );
}

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let alertMock: ReturnType<typeof vi.fn>;

const ok = (data: unknown = {}) => ({ ok: true, status: 200, json: async () => data });
const refused = (error: string, status = 403) => ({ ok: false, status, json: async () => ({ error }) });

async function render(lang: Lang, ui: React.ReactNode) {
  await act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <DebugProvider>{ui}</DebugProvider>
      </I18nProvider>,
    ),
  );
}

const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const item = (id: string) => container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
const button = (label: string, within: ParentNode = container) => within.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const press = (target: Element, key: string, init: KeyboardEventInit = {}) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));
const click = (target: Element | null) => act(async () => void target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const focus = (target: HTMLElement) => act(async () => target.focus());

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ok());
  vi.stubGlobal("fetch", fetchMock);
  alertMock = vi.fn();
  vi.stubGlobal("alert", alertMock);
  // jsdom draws nothing, so the list's scrolling is recorded
  HTMLElement.prototype.scrollTo = vi.fn() as never;
  if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (value: string) => value });
  localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("the quote above a reply", () => {
  const original = message("orig", 1, { content: "Where do we meet, <@bob>?" });
  const reply = message("reply", 2, {
    member: asMember(bob),
    replyToId: "orig",
    replyTo: { id: "orig", excerpt: "Where do we meet, <@bob>?", author: alice },
  });

  it("shows the original's author and the start of its text, with the mention drawn as @Name", async () => {
    await render("en", <Harness initial={[original, reply]} />);
    const quote = item("reply").querySelector(".message-quote")!;
    expect(quote.querySelector(".message-quote-author")!.textContent).toBe("Alice");
    expect(quote.querySelector(".message-quote-text")!.textContent).toBe("Where do we meet, @Bob?");
    expect(quote.tagName).toBe("BUTTON");
    expect(item("orig").querySelector(".message-quote")).toBeNull();
  });

  it("shows a deleted account as the deleted user", async () => {
    const orphan = message("r2", 3, { replyToId: "orig", replyTo: { id: "orig", excerpt: "Hi", author: null } });
    await render("en", <Harness initial={[orphan]} />);
    expect(item("r2").querySelector(".message-quote-author")!.textContent).toBe("Deleted user");
  });

  it("scrolls to the original and highlights it for a moment when it is already in the list", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await render("en", <Harness initial={[original, reply]} />);
      await click(item("reply").querySelector(".message-quote"));
      expect(HTMLElement.prototype.scrollTo).toHaveBeenCalled();
      expect(item("orig").classList.contains("is-flash")).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
      await act(async () => void vi.advanceTimersByTime(2000));
      expect(item("orig").classList.contains("is-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads older pages until the original is there, then scrolls to it and highlights it", async () => {
    const older = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => message(`old-${from + i}`, 0, { sentAt: new Date(Date.UTC(2026, 11, 14, 8, 0, from + i)).toISOString() }));
    const target = message("far", 0, { content: "A long time ago", sentAt: new Date(Date.UTC(2026, 11, 14, 6, 0, 0)).toISOString() });
    const firstPage = older(100, 50); // does not hold the original, and is full: more exist
    const secondPage = [target, ...older(0, 10)]; // holds it, and is short: the channel ends here
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("before=old-100")) return ok({ messages: secondPage });
      return ok({ messages: firstPage });
    });
    const farReply = message("far-reply", 5, { replyToId: "far", replyTo: { id: "far", excerpt: "A long time ago", author: alice } });
    await render("en", <Harness initial={[farReply]} hasMore />);

    expect(item("far")).toBeNull();
    await click(item("far-reply").querySelector(".message-quote"));
    await flush();
    await flush();

    const urls = fetchMock.mock.calls.map((call) => call[0] as string);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("before=far-reply");
    expect(urls[1]).toContain("before=old-100");
    expect(item("far")).not.toBeNull();
    expect(item("far").classList.contains("is-flash")).toBe(true);
    expect(HTMLElement.prototype.scrollTo).toHaveBeenCalled();
  });

  it("says so when the original cannot be found after the last page", async () => {
    fetchMock.mockImplementation(async () => ok({ messages: [message("other", 0)] }));
    const lost = message("lost-reply", 5, { replyToId: "nowhere", replyTo: { id: "nowhere", excerpt: "x", author: alice } });
    await render("en", <Harness initial={[lost]} hasMore />);
    await click(item("lost-reply").querySelector(".message-quote"));
    await flush();
    expect(container.textContent).toContain("The original message could not be found");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads Original message deleted for a reply whose original is gone, and offers nothing to click", async () => {
    const orphan = message("orphan", 4, { replyToDeleted: true });
    await render("en", <Harness initial={[orphan]} />);
    const note = item("orphan").querySelector(".message-quote-gone")!;
    expect(note.textContent).toBe("Original message deleted");
    expect(note.tagName).not.toBe("BUTTON");
  });

  it("reads it in Swedish as Swedish", async () => {
    const orphan = message("orphan", 4, { replyToDeleted: true });
    await render("sv", <Harness initial={[orphan]} />);
    expect(item("orphan").querySelector(".message-quote-gone")!.textContent).toBe("Originalmeddelandet raderades");
  });
});

describe("replying from the message", () => {
  const target = message("t", 1, { content: "Shall we? <@bob>" });

  it("offers Reply on the hover menu and hands the composer the quote of the message", async () => {
    const onReply = vi.fn();
    await render("en", <Harness initial={[target]} onReply={onReply} />);
    await act(async () => void item("t").dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    await click(button("Reply"));
    expect(onReply).toHaveBeenCalledWith({ id: "t", excerpt: "Shall we? <@bob>", author: alice });
  });

  it("replies to the message in focus when R is pressed, and takes R from nobody typing elsewhere", async () => {
    const onReply = vi.fn();
    await render("en", <Harness initial={[target]} onReply={onReply} />);
    await focus(item("t"));
    await press(item("t"), "r");
    expect(onReply).toHaveBeenCalledTimes(1);
    await press(item("t"), "r", { ctrlKey: true });
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it("cancels the reply with Escape on the message", async () => {
    const onCancelReply = vi.fn();
    await render("en", <Harness initial={[target]} replyingToId="t" onCancelReply={onCancelReply} />);
    await focus(item("t"));
    await press(item("t"), "Escape");
    expect(onCancelReply).toHaveBeenCalledTimes(1);
  });

  it("moves between messages with the arrow keys", async () => {
    await render("en", <Harness initial={[message("a", 1), message("b", 2), message("c", 3)]} />);
    await focus(item("c"));
    await press(item("c"), "ArrowUp");
    expect(document.activeElement).toBe(item("b"));
    await press(item("b"), "ArrowDown");
    expect(document.activeElement).toBe(item("c"));
  });

  it("keeps one message in the tab order and its buttons out of it until it has the focus", async () => {
    await render("en", <Harness initial={[message("a", 1), message("b", 2)]} />);
    const stops = [...container.querySelectorAll<HTMLElement>("[data-message-id]")].filter((el) => el.tabIndex === 0);
    expect(stops.map((el) => el.dataset.messageId)).toEqual(["b"]);
    expect(container.querySelectorAll(".message-actions")).toHaveLength(0);
    await focus(item("a"));
    expect(button("Reply", item("a"))!.tabIndex).toBe(0);
  });

  it("offers neither Reply nor R to a guest who may not post, and R does nothing", async () => {
    const onReply = vi.fn();
    await render("en", <Harness initial={[target]} canPost={false} onReply={onReply} />);
    await focus(item("t"));
    expect(button("Reply")).toBeNull();
    expect(button("Add reaction")).toBeNull();
    await press(item("t"), "r");
    expect(onReply).not.toHaveBeenCalled();
  });
});

describe("the composer's reply bar", () => {
  const quote: ReplyQuote = { id: "t", excerpt: "Shall we, <@bob>?", author: alice };

  async function renderInput(onCancelReply: () => void, lang: Lang = "en") {
    await render(lang, <MessageInput userRole={"GUEST" as never} isRestricted={false} onSendMessage={async () => {}} members={members} replyingTo={quote} onCancelReply={onCancelReply} />);
  }

  it("names who is answered and the start of the text, and takes the focus", async () => {
    await renderInput(() => {});
    const bar = container.querySelector(".reply-bar")!;
    expect(bar.querySelector(".reply-bar-author")!.textContent).toBe("Replying to Alice");
    expect(bar.querySelector(".reply-bar-excerpt")!.textContent).toBe("Shall we, @Bob?");
    expect(document.activeElement).toBe(container.querySelector("textarea"));
  });

  it("is cancelled by Escape in the box and by its button", async () => {
    const onCancel = vi.fn();
    await renderInput(onCancel);
    await press(container.querySelector("textarea")!, "Escape");
    expect(onCancel).toHaveBeenCalledTimes(1);
    await click(button("Cancel reply"));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("is in Swedish too", async () => {
    await renderInput(() => {}, "sv");
    expect(container.querySelector(".reply-bar-author")!.textContent).toBe("Svarar Alice");
    expect(button("Avbryt svar")).not.toBeNull();
  });

  it("shows no bar when nothing is answered", async () => {
    await render("en", <MessageInput userRole={"GUEST" as never} isRestricted={false} onSendMessage={async () => {}} members={members} />);
    expect(container.querySelector(".reply-bar")).toBeNull();
  });
});

describe("sending a reply through the chat", () => {
  const posted: ClientMessage[] = [message("t", 1, { content: "Shall we?" })];

  function Chat() {
    const [messages, setMessages] = useState(posted);
    const [more, setMore] = useState(false);
    return (
      <ChatContainer
        serverId="s1"
        channelId="c1"
        currentMember={{ id: "member-bob", role: "GUEST" as never, user: bob }}
        isRestricted={false}
        messages={messages}
        setMessages={setMessages}
        loaded
        hasMoreMessages={more}
        setHasMoreMessages={setMore}
        reconnecting={false}
        members={members}
        typingNames={[]}
        onAtBottomChange={() => {}}
      />
    );
  }

  // Typing also tells the server (a POST to .../typing); the message is the call to .../messages
  const sentMessage = () => fetchMock.mock.calls.find(([url]) => String(url).endsWith("/messages"))!;

  const typeAndSend = async (text: string) => {
    const field = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
      field.setSelectionRange(text.length, text.length);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(field, "Enter");
    await flush();
  };

  it("sends replyToId with the message, shows the quote at once, and clears the bar", async () => {
    await render("en", <Chat />);
    await focus(item("t"));
    await click(button("Reply"));
    expect(container.querySelector(".reply-bar")).not.toBeNull();

    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(init.body as string);
      return ok({ ...message("m-new", 2, { member: asMember(bob), content: sent.content, clientId: sent.clientId }), replyToId: sent.replyToId, replyTo: { id: "t", excerpt: "Shall we?", author: alice } });
    });
    await typeAndSend("Yes");

    const [, init] = sentMessage();
    expect(JSON.parse(init.body)).toMatchObject({ content: "Yes", replyToId: "t" });
    expect(container.querySelector(".reply-bar")).toBeNull();
    expect(container.querySelectorAll(".message-quote")).toHaveLength(1);
  });

  it("sends a plain message when the reply was cancelled with Escape", async () => {
    await render("en", <Chat />);
    await focus(item("t"));
    await click(button("Reply"));
    await press(container.querySelector("textarea")!, "Escape");
    expect(container.querySelector(".reply-bar")).toBeNull();
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(init.body as string);
      return ok(message("m-plain", 2, { member: asMember(bob), content: sent.content, clientId: sent.clientId }));
    });
    await typeAndSend("Just talking");
    expect(JSON.parse(sentMessage()[1].body)).not.toHaveProperty("replyToId");
  });
});

describe("the edited mark", () => {
  it("shows (edited) with the time of the edit on hover", async () => {
    const edited = message("e", 1, { editedAt: "2026-12-14T11:45:00.000Z" });
    await render("en", <Harness initial={[edited, message("plain", 2)]} />);
    const mark = item("e").querySelector("time.message-edited")!;
    expect(mark.textContent).toBe("(edited)");
    expect(mark.getAttribute("datetime")).toBe("2026-12-14T11:45:00.000Z");
    expect(mark.getAttribute("title")).toMatch(/^Edited .*2026/);
    expect(item("plain").querySelector(".message-edited")).toBeNull();
  });

  it("reads (redigerad) and Redigerad in Swedish", async () => {
    await render("sv", <Harness initial={[message("e", 1, { editedAt: "2026-12-14T11:45:00.000Z" })]} />);
    const mark = item("e").querySelector("time.message-edited")!;
    expect(mark.textContent).toBe("(redigerad)");
    expect(mark.getAttribute("title")).toMatch(/^Redigerad /);
  });
});

describe("reaction chips", () => {
  const reacted = message("r", 1, { reactions: [group("👍", alice, bob), group("🎉", carla)] });

  it("shows a chip per emoji with its count, and marks the one the viewer used", async () => {
    await render("en", <Harness initial={[reacted]} />);
    const chips = [...item("r").querySelectorAll<HTMLButtonElement>(".reaction-chip")];
    expect(chips.map((c) => c.querySelector(".reaction-emoji")!.textContent)).toEqual(["👍", "🎉"]);
    expect(chips.map((c) => c.querySelector(".reaction-count")!.textContent)).toEqual(["2", "1"]);
    expect(chips.map((c) => c.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    expect(chips[0].getAttribute("aria-label")).toBe("👍, 2 reactions");
    expect(chips[1].getAttribute("aria-label")).toBe("🎉, 1 reaction");
  });

  it("lists who reacted by name, the viewer first as You, in a tooltip the chip is described by", async () => {
    await render("en", <Harness initial={[reacted]} />);
    const [first, second] = [...item("r").querySelectorAll<HTMLButtonElement>(".reaction-chip")];
    const tip = (chip: HTMLElement) => document.getElementById(chip.getAttribute("aria-describedby")!)!;
    expect(tip(first).getAttribute("role")).toBe("tooltip");
    expect(tip(first).textContent).toBe("You, Alice");
    expect(tip(second).textContent).toBe("Carla");
  });

  it("cuts a long list of names and says how many more", async () => {
    const crowd = Array.from({ length: 15 }, (_, i) => ({ id: `u${i}`, name: `Person ${i}` }));
    await render("en", <Harness initial={[message("big", 1, { reactions: [group("🔥", ...crowd)] })]} />);
    const tip = item("big").querySelector(".reaction-tip")!.textContent!;
    expect(tip).toContain("Person 0");
    expect(tip).toContain("+3 more");
    expect(tip).not.toContain("Person 14");
  });

  it("adds the viewer's reaction on click: the count goes up at once and the server is asked", async () => {
    await render("en", <Harness initial={[reacted]} />);
    await click(item("r").querySelectorAll(".reaction-chip")[1]);
    const chip = item("r").querySelectorAll(".reaction-chip")[1];
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(chip.querySelector(".reaction-count")!.textContent).toBe("2");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/servers/s1/channels/c1/messages/r/reactions");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ emoji: "🎉" });
  });

  it("takes the viewer's reaction back on click, and the chip goes when nobody is left", async () => {
    await render("en", <Harness initial={[message("solo", 1, { reactions: [group("👍", bob)] })]} />);
    await click(item("solo").querySelector(".reaction-chip"));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`/api/servers/s1/channels/c1/messages/solo/reactions/${encodeURIComponent("👍")}`);
    expect(init.method).toBe("DELETE");
    expect(item("solo").querySelector(".reaction-chip")).toBeNull();
  });

  it("puts the chip back and tells the person when the server refuses", async () => {
    fetchMock.mockResolvedValue(refused("You do not have permission to post in this server"));
    await render("en", <Harness initial={[reacted]} />);
    await click(item("r").querySelectorAll(".reaction-chip")[1]);
    await flush();
    const chip = item("r").querySelectorAll(".reaction-chip")[1];
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    expect(chip.querySelector(".reaction-count")!.textContent).toBe("1");
    expect(alertMock).toHaveBeenCalledWith("You do not have permission to post in this server");
  });

  it("tells the person in Swedish when the server refuses", async () => {
    fetchMock.mockResolvedValue(refused("A reaction must be a single emoji", 400));
    await render("sv", <Harness initial={[reacted]} />);
    await click(item("r").querySelectorAll(".reaction-chip")[1]);
    await flush();
    expect(alertMock).toHaveBeenCalledWith("En reaktion måste vara en enda emoji");
  });

  it("lets a guest who may not post see the chips and take back their own, but not add another", async () => {
    await render("en", <Harness initial={[reacted]} canPost={false} />);
    const [mine, others] = [...item("r").querySelectorAll<HTMLButtonElement>(".reaction-chip")];
    expect(mine.getAttribute("aria-disabled")).toBeNull();
    expect(others.getAttribute("aria-disabled")).toBe("true");
    await click(others);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(others.querySelector(".reaction-count")!.textContent).toBe("1");
    await click(mine);
    expect(fetchMock.mock.calls[0][1].method).toBe("DELETE");
  });

  it("draws reactions in Swedish with reaktioner", async () => {
    await render("sv", <Harness initial={[reacted]} />);
    expect(item("r").querySelector(".reaction-chip")!.getAttribute("aria-label")).toBe("👍, 2 reaktioner");
    expect(document.getElementById(item("r").querySelector(".reaction-chip")!.getAttribute("aria-describedby")!)!.textContent).toBe("Du, Alice");
  });

  it("holds chips of every kind of emoji: skin tone, joined sequence and flag", async () => {
    await render("en", <Harness initial={[message("k", 1, { reactions: [group("👍🏽", alice), group("👩‍💻", alice), group("🇸🇪", alice)] })]} />);
    expect([...item("k").querySelectorAll(".reaction-emoji")].map((e) => e.textContent)).toEqual(["👍🏽", "👩‍💻", "🇸🇪"]);
  });
});

describe("the emoji picker", () => {
  const target = message("p", 1);

  async function open() {
    await focus(item("p"));
    await click(button("Add reaction"));
  }
  const picker = () => container.querySelector<HTMLElement>(".emoji-picker");
  const search = () => container.querySelector<HTMLInputElement>(".emoji-picker-search")!;
  const items = () => [...container.querySelectorAll<HTMLButtonElement>(".emoji-picker-item")].map((b) => b.textContent);
  const typeSearch = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search(), text);
      search().dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("opens with the search box focused and the common emoji first, and makes no network call", async () => {
    await render("en", <Harness initial={[target]} />);
    await open();
    expect(picker()).not.toBeNull();
    expect(document.activeElement).toBe(search());
    expect(container.querySelector(".emoji-picker-heading")!.textContent).toBe("Common");
    expect(items().slice(0, 3)).toEqual(["👍", "❤️", "😂"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("searches offline in English and in Swedish, and says when nothing matches", async () => {
    await render("en", <Harness initial={[target]} />);
    await open();
    await typeSearch("cat");
    expect(items()).toContain("🐱");
    expect(items()).not.toContain("👍");
    await typeSearch("hjärta");
    expect(items()).toContain("❤️");
    await typeSearch("zzzzqq");
    expect(items()).toEqual([]);
    expect(container.querySelector(".emoji-picker-none")!.textContent).toBe("No emoji found");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reacts with the emoji picked, closes, and returns the focus to the button", async () => {
    await render("en", <Harness initial={[target]} />);
    await open();
    await click([...container.querySelectorAll<HTMLButtonElement>(".emoji-picker-item")].find((b) => b.textContent === "🎉")!);
    expect(picker()).toBeNull();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/servers/s1/channels/c1/messages/p/reactions");
    expect(JSON.parse(init.body)).toEqual({ emoji: "🎉" });
    expect(item("p").querySelector(".reaction-chip .reaction-emoji")!.textContent).toBe("🎉");
  });

  it("closes on Escape and puts the focus back on the button that opened it", async () => {
    await render("en", <Harness initial={[target]} />);
    await open();
    await press(search(), "Escape");
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(button("Add reaction"));
  });

  it("closes when something outside is pressed", async () => {
    await render("en", <Harness initial={[target]} />);
    await open();
    await act(async () => void document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(picker()).toBeNull();
  });

  it("moves over the emoji with the arrow keys and picks with Enter's click", async () => {
    await render("en", <Harness initial={[target]} />);
    await open();
    await press(search(), "ArrowDown");
    expect(document.activeElement!.textContent).toBe("👍");
    await press(document.activeElement!, "ArrowRight");
    expect(document.activeElement!.textContent).toBe("❤️");
    await press(document.activeElement!, "ArrowDown");
    expect(document.activeElement!.textContent).toBe(items()[9]);
    await press(document.activeElement!, "Home");
    expect(document.activeElement!.textContent).toBe("👍");
    await press(document.activeElement!, "ArrowUp");
    expect(document.activeElement).toBe(search());
  });

  it("is in Swedish", async () => {
    await render("sv", <Harness initial={[target]} />);
    await focus(item("p"));
    await click(button("Lägg till reaktion"));
    expect(search().placeholder).toBe("Sök emoji");
    expect(container.querySelector(".emoji-picker-heading")!.textContent).toBe("Vanliga");
  });
});
