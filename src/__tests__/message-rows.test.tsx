// The messages of a channel are rows that redraw one at a time, and a run of messages by one person shares a header.
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import MessageList from "@/components/chat/MessageList";
import { continuesRun, GROUP_WINDOW_MS } from "@/lib/message-groups";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// How many times each message's text was drawn: a row that was not redrawn does not draw its text again
const drawn = vi.hoisted(() => ({ counts: new Map<string, number>() }));
vi.mock("@/components/chat/MessageText", () => ({
  default: ({ content }: { content: string }) => {
    drawn.counts.set(content, (drawn.counts.get(content) ?? 0) + 1);
    return <>{content}</>;
  },
}));

const ann = { id: "ann", name: "Ann" };
const bob = { id: "bob", name: "Bob" };
const names = new Map([[ann.id, ann.name], [bob.id, bob.name]]);

const make = (id: string, user: { id: string; name: string }, minutes: number, extra: Partial<ClientMessage> = {}): ClientMessage => ({
  id,
  clientId: `client-${id}`,
  content: `text ${id}`,
  sentAt: new Date(Date.UTC(2026, 11, 14, 10, minutes, 0)).toISOString(),
  sequence: minutes,
  status: "SENT",
  serverId: "s1",
  channelId: "c1",
  member: { id: `member-${user.id}`, role: "GUEST", user } as never,
  replyToId: null,
  replyTo: null,
  replyToDeleted: false,
  editedAt: null,
  reactions: [],
  ...extra,
});

describe("continuesRun", () => {
  const first = make("a", ann, 0);

  it("continues a run by the same person a short time later", () => {
    expect(continuesRun(first, make("b", ann, 3))).toBe(true);
  });

  it("starts a new run for another person, after the window, and with nothing before it", () => {
    expect(continuesRun(first, make("b", bob, 1))).toBe(false);
    expect(continuesRun(first, make("b", ann, GROUP_WINDOW_MS / 60_000 + 1))).toBe(false);
    expect(continuesRun(undefined, make("b", ann, 1))).toBe(false);
  });

  it("keeps the header of a message that needs one", () => {
    expect(continuesRun(first, make("b", ann, 1, { replyToId: "x" }))).toBe(false);
    expect(continuesRun(first, make("b", ann, 1, { editedAt: "2026-12-14T10:05:00.000Z" }))).toBe(false);
    expect(continuesRun(first, make("b", ann, 1, { status: "FAILED" }))).toBe(false);
    expect(continuesRun(first, make("b", ann, 1), { blockedIds: new Set(["ann"]) })).toBe(false);
  });

  it("never joins an author who is gone to another one", () => {
    const gone = make("g", ann, 1, { member: null, author: null });
    expect(continuesRun(make("h", ann, 0, { member: null, author: null }), gone)).toBe(false);
  });
});

// The list's own setter, for a message that arrives after the list is drawn
let setList: (next: (prev: ClientMessage[]) => ClientMessage[]) => void = () => {};

function Harness({ initial }: { initial: ClientMessage[] }) {
  const [messages, setMessages] = useState(initial);
  const [more, setMore] = useState(false);
  useEffect(() => {
    setList = setMessages;
  }, []);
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
const rows = () => [...container.querySelectorAll<HTMLElement>(".message-item")];

async function render(initial: ClientMessage[], lang: "en" | "sv" = "en") {
  await act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <DebugProvider>
          <Harness initial={initial} />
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
  drawn.counts.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("the rows of a message list", () => {
  const list = () => [make("m1", ann, 0), make("m2", ann, 2), make("m3", bob, 3), make("m4", bob, 30)];

  it("draws a run by one person under one name and avatar, and keeps the name for a screen reader", async () => {
    await render(list());
    expect(rows().map((row) => row.classList.contains("is-grouped"))).toEqual([false, true, false, false]);
    const [first, second] = rows();
    expect(first.querySelector(".message-avatar")).not.toBeNull();
    expect(second.querySelector(".message-avatar")).toBeNull();
    expect(second.querySelector(".message-gutter")?.textContent).toMatch(/\d\d:\d\d/);
    // The header is still there, in a box a screen reader reads and the eye does not meet
    expect(second.querySelector(".message-header-quiet .message-author")?.textContent).toBe("Ann");
  });

  it("redraws only the message the pointer is on", async () => {
    await render(list());
    const before = new Map(drawn.counts);

    await act(async () => {
      rows()[2].dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    });
    expect(rows()[2].querySelector(".message-actions")).not.toBeNull();

    // The hovered row drew again for its toolbar; the other three kept what they had drawn
    for (const id of ["m1", "m2", "m4"]) expect(drawn.counts.get(`text ${id}`)).toBe(before.get(`text ${id}`));
  });

  it("marks the toolbar to go under its message when the list has no room above", async () => {
    await render(list());
    // The list starts 100 px down the page; each toolbar would stand where the test says
    let toolbarTop = 60;
    const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: this.classList.contains("message-actions") ? toolbarTop : 100, bottom: 0 } as DOMRect;
    });
    const hover = (row: number) =>
      act(async () => {
        rows()[row].dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
      });

    await hover(0);
    expect(rows()[0].querySelector(".message-actions")?.classList.contains("is-below")).toBe(true);

    toolbarTop = 300;
    await hover(2);
    expect(rows()[2].querySelector(".message-actions")?.classList.contains("is-below")).toBe(false);
    measure.mockRestore();
  });

  it("redraws only the message being edited while the text is typed", async () => {
    await render(list());
    await act(async () => {
      rows()[3].dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    });
    const edit = rows()[3].querySelector<HTMLButtonElement>("button[aria-label='Edit message']")!;
    await act(async () => edit.click());
    const before = new Map(drawn.counts);

    const box = rows()[3].querySelector<HTMLTextAreaElement>("textarea")!;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    for (const text of ["x", "xy", "xyz"]) {
      await act(async () => {
        set.call(box, text);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    for (const id of ["m1", "m2", "m3"]) expect(drawn.counts.get(`text ${id}`)).toBe(before.get(`text ${id}`));
  });
});

describe("what a list tells a screen reader", () => {
  const hover = (row: HTMLElement) =>
    act(async () => void row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body })));
  const press = (label: string) => act(async () => rows()[0].querySelector<HTMLButtonElement>(`button[aria-label='${label}']`)!.click());

  it.each([
    ["en", "Edit message"],
    ["sv", "Redigera meddelande"],
  ] as const)("names the edit box in %s", async (lang, label) => {
    await render([make("m1", bob, 0)], lang);
    await hover(rows()[0]);
    await press(label);
    expect(rows()[0].querySelector("textarea")!.getAttribute("aria-label")).toBe(label);
  });

  it("says as an alert that a message was not sent, and why", async () => {
    await render([make("m1", bob, 0, { status: "FAILED", error: "Failed to fetch" })]);
    const alert = rows()[0].querySelector("[role=alert]")!;
    expect(alert.textContent).toBe("Failed to send: Failed to fetch");
    // The button stays a button: the alert stands beside it
    expect(rows()[0].querySelector("button.message-retry")!.getAttribute("role")).toBeNull();
  });

  it("raises no alert for a message that was sent", async () => {
    await render([make("m1", bob, 0)]);
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it.each([
    ["en", "Copy link to message", "/en/servers/s1/c1?m=m1"],
    ["sv", "Kopiera länk till meddelandet", "/servers/s1/c1?m=m1"],
  ] as const)("copies the address that opens the channel at the message, in %s", async (lang, label, address) => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await render([make("m1", bob, 0)], lang);
    await hover(rows()[0]);
    await press(label);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}${address}`);
  });

  it("says as an alert that a link was not copied", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: async () => Promise.reject(new Error("no permission")) } });
    await render([make("m1", bob, 0)]);
    await hover(rows()[0]);
    await press("Copy link to message");
    expect(container.querySelector("[role=alert]")!.textContent).toBe("The link could not be copied.");
  });
});

describe("following a new message", () => {
  const lastScroll = () => vi.mocked(HTMLElement.prototype.scrollTo).mock.calls.at(-1)![0] as unknown as ScrollToOptions;

  it.each([
    [false, "smooth"],
    [true, "auto"],
  ])("with reduced motion %s it scrolls %s", async (reduced, behavior) => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query === "(prefers-reduced-motion: reduce)" }));
    await render([make("m1", ann, 0)]);
    vi.mocked(HTMLElement.prototype.scrollTo).mockClear();
    await act(async () => setList((prev) => [...prev, make("m2", ann, 1)]));
    expect(lastScroll().behavior).toBe(behavior);
  });
});
