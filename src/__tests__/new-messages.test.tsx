// A message that arrives in the open list is read out by a screen reader; what was already there, an older page, one's own
// message and a blocked person's are not.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import NewMessageAnnouncer from "@/components/chat/NewMessageAnnouncer";
import { I18nProvider } from "@/i18n/I18nProvider";
import { newMessages } from "@/lib/new-messages";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ann = { id: "ann", name: "Ann" };
const bob = { id: "bob", name: "Bob" };
const nobody: ReadonlySet<string> = new Set();
const names = new Map([[ann.id, ann.name], [bob.id, bob.name]]);

const make = (id: string, author: { id: string; name: string }, minute: number, extra: Partial<ClientMessage> = {}): ClientMessage => ({
  id,
  clientId: `client-${id}`,
  content: `text ${id}`,
  sentAt: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
  sequence: minute,
  status: "SENT",
  serverId: "s1",
  channelId: "c1",
  member: null,
  author: author as never,
  ...extra,
});

describe("newMessages", () => {
  const first = newMessages(null, [make("b", bob, 5)], ann.id, nobody);
  const arrivedAfter = (messages: ClientMessage[], blocked = nobody) => newMessages(first.heard, messages, ann.id, blocked).arrived.map((m) => m.id);

  it("finds nothing new at the first look", () => {
    expect(first.arrived).toEqual([]);
  });

  it("finds another person's message, once", () => {
    const next = newMessages(first.heard, [make("b", bob, 5), make("c", bob, 6)], ann.id, nobody);
    expect(next.arrived.map((m) => m.id)).toEqual(["c"]);
    expect(newMessages(next.heard, [make("b", bob, 5), make("c", bob, 6)], ann.id, nobody).arrived).toEqual([]);
  });

  it("leaves out an older page, one's own, a blocked person's and one still being sent", () => {
    expect(arrivedAfter([make("a", bob, 1), make("b", bob, 5)])).toEqual([]);
    expect(arrivedAfter([make("c", ann, 6)])).toEqual([]);
    expect(arrivedAfter([make("c", bob, 6)], new Set([bob.id]))).toEqual([]);
    expect(arrivedAfter([make("c", bob, 6, { status: "PENDING" })])).toEqual([]);
  });
});

describe("NewMessageAnnouncer", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
  });
  afterEach(() => act(() => root.unmount()));

  const show = (messages: ClientMessage[], ready = true) =>
    act(() =>
      root.render(
        <I18nProvider lang="en">
          <NewMessageAnnouncer messages={messages} ready={ready} me={ann.id} blocked={nobody} names={names} />
        </I18nProvider>,
      ),
    );
  const said = () => container.querySelector("[aria-live='polite']")!.textContent;

  it("says nothing on opening, then who wrote and what, with a mention read as a name", () => {
    show([], false);
    show([make("a", bob, 1)]);
    expect(said()).toBe("");
    show([make("a", bob, 1), make("b", bob, 2, { content: "hi <@ann>" })]);
    expect(said()).toBe("New message from Bob: hi @Ann");
  });

  it("counts several that came at once, and says that one holds only a file", () => {
    show([]);
    show([make("a", bob, 1, { content: "" })]);
    expect(said()).toBe("New message from Bob with a file");
    show([make("a", bob, 1), make("b", bob, 2), make("c", bob, 3)]);
    expect(said()).toBe("2 new messages");
  });

  it("keeps no words of a message that was deleted or rewritten since", () => {
    show([]);
    show([make("a", bob, 1)]);
    show([]);
    expect(said()).toBe("");
    show([make("b", bob, 2)]);
    show([make("b", bob, 2, { content: "rewritten" })]);
    expect(said()).toBe("");
  });

  it("starts over while the list is not the open channel's", () => {
    show([make("a", bob, 1)]);
    show([make("a", bob, 1)], false);
    show([make("z", bob, 9)]);
    expect(said()).toBe("");
  });
});
