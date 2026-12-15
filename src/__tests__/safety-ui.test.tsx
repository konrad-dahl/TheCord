// Blocking and reporting in the browser, in both languages: a blocked person's messages are a notice the blocker can open
// and close again, the block and report forms from a message's menu and from the member list (what each one sends), the
// list of blocked people in Settings, and the queue page for the people who may read it.
import { useState, act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MembersList from "@/components/chat/MembersList";
import MessageList from "@/components/chat/MessageList";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import BlockedPeople from "@/components/settings/BlockedPeople";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh }) }));

const me = { id: "u-me", name: "Me" };
const bob = { id: "u-bob", name: "Bob" };
const carla = { id: "u-carla", name: "Carla" };

const message = (id: string, author: { id: string; name: string }, content: string): ClientMessage => ({
  id,
  clientId: `client-${id}`,
  content,
  sentAt: new Date(Date.UTC(2026, 11, 15, 10, 0, Number(id.replace(/\D/g, "")))).toISOString(),
  sequence: Number(id.replace(/\D/g, "")),
  status: "SENT",
  serverId: "s1",
  channelId: "c1",
  member: { id: `member-${author.id}`, role: "GUEST", user: author } as never,
  replyToId: null,
  replyTo: null,
  replyToDeleted: false,
  editedAt: null,
  reactions: [],
});

const history = [message("m1", bob, "a rude thing from Bob"), message("m2", carla, "a kind thing from Carla"), message("m3", me, "my own line")];

function List({ direct = false }: { direct?: boolean }) {
  const [messages, setMessages] = useState(history);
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
      currentMember={{ id: "member-me", role: "GUEST" as never, user: me }}
      names={new Map([[bob.id, bob.name]])}
      onAtBottomChange={() => {}}
      canPost
      onReply={() => {}}
      replyingToId={null}
      onCancelReply={() => {}}
      direct={
        direct
          ? { messagesPath: "/api/conversations/conv-1/messages", toClient: (raw: never) => raw as ClientMessage, empty: { title: "x", text: "y" } }
          : undefined
      }
    />
  );
}

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

const ok = (data: unknown = {}) => ({ ok: true, status: 200, json: async () => data });
const refused = (error: string, status = 403) => ({ ok: false, status, json: async () => ({ error }) });
const click = (target: Element | null) => act(async () => void target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const buttonWithText = (text: string, within: ParentNode = container) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text) ?? null;
const type = (input: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(async () => {
    const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
const submit = (form: HTMLFormElement) => act(async () => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const item = (id: string) => container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
const hover = (id: string) => act(async () => void item(id).dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
const body = (call: number) => JSON.parse(fetchMock.mock.calls[call][1].body);

async function render(lang: Lang, ui: ReactElement, blockedIds: string[] = []) {
  localStorage.setItem("debug-mode", "false");
  await act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <DebugProvider>
          <PresenceProvider>
            <BlocksProvider initial={blockedIds}>{ui}</BlocksProvider>
          </PresenceProvider>
        </DebugProvider>
      </I18nProvider>,
    ),
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ok());
  vi.stubGlobal("fetch", fetchMock);
  HTMLElement.prototype.scrollTo = vi.fn() as never;
  if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (value: string) => value });
  refresh.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe.each(["en", "sv"] as const)("a blocked person's messages (%s)", (lang) => {
  const s = dictionary[lang].safety;

  it("is a notice with the person's name and no text, until the blocker opens it", async () => {
    await render(lang, <List />, [bob.id]);
    expect(item("m1").textContent).toContain(s.blockedMessageFrom("Bob"));
    expect(item("m1").textContent).not.toContain("a rude thing from Bob");
    expect(item("m1").querySelector(".message-text")).toBeNull();
    // Everyone else's messages are as they were
    expect(item("m2").textContent).toContain("a kind thing from Carla");
    expect(item("m3").textContent).toContain("my own line");

    await click(buttonWithText(s.showBlocked, item("m1")));
    expect(item("m1").textContent).toContain("a rude thing from Bob");
    expect(item("m1").textContent).not.toContain(s.blockedMessageFrom("Bob"));

    await click(buttonWithText(s.hideBlocked, item("m1")));
    expect(item("m1").textContent).not.toContain("a rude thing from Bob");
  });

  it("offers no reply, reaction or edit on the notice", async () => {
    await render(lang, <List />, [bob.id]);
    await hover("m1");
    expect(item("m1").querySelector(".message-actions")).toBeNull();
  });

  it("is a notice in a direct conversation too", async () => {
    await render(lang, <List direct />, [bob.id]);
    expect(item("m1").textContent).toContain(s.blockedMessageFrom("Bob"));
    expect(item("m1").textContent).not.toContain("a rude thing from Bob");
  });
});

describe("blocking from a message's menu", () => {
  it("asks first, sends nothing until Block is pressed, and then hides the person's messages at once", async () => {
    await render("en", <List />);
    await hover("m1");
    await click(item("m1").querySelector('button[aria-label^="Block Bob"]'));
    const ask = item("m1").querySelector(".safety-form")!;
    expect(ask.textContent).toContain("Block Bob?");
    expect(fetchMock).not.toHaveBeenCalled();

    await click(buttonWithText("Block", ask));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/blocks");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    expect(body(0)).toEqual({ userId: "u-bob" });
    expect(item("m1").textContent).toContain("Blocked message from Bob");
    expect(item("m1").querySelector(".safety-form")).toBeNull();
  });

  it("leaves the messages alone when the server refuses, and says why", async () => {
    fetchMock.mockImplementation(async () => refused("User not found", 404));
    await render("sv", <List />);
    await hover("m1");
    await click(item("m1").querySelector('button[aria-label^="Blockera Bob"]'));
    await click(buttonWithText("Blockera", item("m1").querySelector(".safety-form")!));
    expect(item("m1").querySelector('[role="alert"]')!.textContent).toBe("Användaren hittades inte");
    expect(item("m1").textContent).toContain("a rude thing from Bob");
  });

  it("closes the question on Escape and offers neither action on one's own message", async () => {
    await render("en", <List />);
    await hover("m1");
    await click(item("m1").querySelector('button[aria-label^="Block Bob"]'));
    await act(async () => void item("m1").querySelector(".safety-form")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(item("m1").querySelector(".safety-form")).toBeNull();

    await hover("m3");
    expect(item("m3").querySelector('button[aria-label="Report this message"]')).toBeNull();
    expect(item("m3").querySelector('button[aria-label^="Block"]')).toBeNull();
  });

  it("takes the block back from an opened message", async () => {
    await render("en", <List />, [bob.id]);
    await click(buttonWithText("Show message", item("m1")));
    await hover("m1");
    await click(item("m1").querySelector('button[aria-label="Unblock"]'));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/blocks/u-bob");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
    expect(item("m1").textContent).toContain("a rude thing from Bob");
    expect(item("m1").textContent).not.toContain("Blocked message from Bob");
  });
});

describe("reporting from a message's menu", () => {
  it("sends the message, a reason from the list and the line, and says who reads it", async () => {
    await render("en", <List />);
    await hover("m1");
    await click(item("m1").querySelector('button[aria-label="Report this message"]'));
    const form = item("m1").querySelector<HTMLFormElement>("form.safety-form")!;
    expect(form.textContent).toContain("owner and the moderators of this server read your report");
    const reasons = [...form.querySelectorAll("option")].map((o) => o.textContent);
    expect(reasons).toEqual(Object.values(dictionary.en.safety.reasons));
    expect(reasons).toHaveLength(6);

    await type(form.querySelector("select")!, "SPAM");
    await type(form.querySelector("input")!, "  selling things  ");
    await submit(form);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/reports");
    expect(body(0)).toEqual({ kind: "message", messageId: "m1", reason: "SPAM", note: "selling things" });
    expect(item("m1").querySelector('[role="status"] p')!.textContent).toBe("Report sent. Thank you.");

    await click(buttonWithText("Close", item("m1")));
    expect(item("m1").querySelector(".safety-form")).toBeNull();
  });

  it("sends a report of a direct message to the site's owner and says so", async () => {
    await render("sv", <List direct />);
    await hover("m1");
    await click(item("m1").querySelector('button[aria-label="Rapportera det här meddelandet"]'));
    const form = item("m1").querySelector<HTMLFormElement>("form.safety-form")!;
    expect(form.textContent).toContain("Bara den som driver TheCord läser en rapport om ett direktmeddelande");
    await submit(form);
    expect(body(0)).toEqual({ kind: "directMessage", messageId: "m1", reason: "HARASSMENT" });
  });

  it("keeps the form and shows the server's answer when the report is refused", async () => {
    fetchMock.mockImplementation(async () => refused("You have sent too many reports today", 429));
    await render("sv", <List />);
    await hover("m1");
    await click(item("m1").querySelector('button[aria-label="Rapportera det här meddelandet"]'));
    await submit(item("m1").querySelector<HTMLFormElement>("form.safety-form")!);
    expect(item("m1").querySelector('[role="alert"]')!.textContent).toBe("Du har skickat för många rapporter i dag");
    expect(item("m1").querySelector("form.safety-form")).not.toBeNull();
  });

  it("caps the line at 300 characters", async () => {
    await render("en", <List />);
    await hover("m1");
    await click(item("m1").querySelector('button[aria-label="Report this message"]'));
    expect(item("m1").querySelector("form.safety-form input")!.getAttribute("maxlength")).toBe("300");
  });
});

describe("blocking and reporting from the member list", () => {
  const members = [
    { id: "member-me", role: "GUEST" as const, user: me },
    { id: "member-bob", role: "GUEST" as const, user: bob },
    { id: "member-carla", role: "OWNER" as const, user: carla },
  ];
  const row = (name: string) => [...container.querySelectorAll<HTMLElement>(".member-item")].find((i) => i.querySelector(".member-name")!.textContent === name)!;
  const more = (name: string) => click(row(name).querySelector(".member-safety-toggle"));

  it("gives every member but oneself a button for it, to a guest as to an owner", async () => {
    await render("en", <MembersList members={members} currentUserId={me.id} currentUserRole="GUEST" serverId="s1" />);
    expect(row("Me").querySelector(".member-safety-toggle")).toBeNull();
    expect(row("Bob").querySelector(".member-safety-toggle")).not.toBeNull();
    expect(row("Carla").querySelector(".member-safety-toggle")).not.toBeNull();
    // The moderation rows are still the ladder's alone: a guest has none
    expect(container.querySelector(".member-row.clickable")).toBeNull();
  });

  it("blocks a member after a question", async () => {
    await render("sv", <MembersList members={members} currentUserId={me.id} currentUserRole="GUEST" serverId="s1" />);
    await more("Bob");
    await click(buttonWithText("Blockera", row("Bob")));
    expect(row("Bob").querySelector(".safety-form")!.textContent).toContain("Blockera Bob?");
    expect(fetchMock).not.toHaveBeenCalled();
    await click(buttonWithText("Blockera", row("Bob").querySelector(".safety-form")!));
    expect(body(0)).toEqual({ userId: "u-bob" });
    expect(row("Bob").querySelector(".safety-form")).toBeNull();
  });

  it("reports a member to the server's moderators, with the server in the request", async () => {
    await render("en", <MembersList members={members} currentUserId={me.id} currentUserRole="GUEST" serverId="s1" />);
    await more("Bob");
    await click(buttonWithText("Report", row("Bob")));
    const form = row("Bob").querySelector<HTMLFormElement>("form.safety-form")!;
    await type(form.querySelector("select")!, "THREATS");
    await submit(form);
    expect(body(0)).toEqual({ kind: "user", userId: "u-bob", serverId: "s1", reason: "THREATS" });
  });

  it("offers Unblock for a person already blocked", async () => {
    await render("en", <MembersList members={members} currentUserId={me.id} currentUserRole="GUEST" serverId="s1" />, [bob.id]);
    await more("Bob");
    expect(buttonWithText("Block", row("Bob"))).toBeNull();
    await click(buttonWithText("Unblock", row("Bob")));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/blocks/u-bob");
  });
});

describe("the list in Settings", () => {
  const people = [
    { user: { id: "u-bob", name: "Bob", avatarId: null }, blockedAt: "2026-12-15T10:00:00.000Z" },
    { user: { id: "u-carla", name: "Carla", avatarId: null }, blockedAt: "2026-12-15T11:00:00.000Z" },
  ];

  it.each(["en", "sv"] as const)("lists the people with an Unblock button each, and takes one off the list (%s)", async (lang) => {
    const s = dictionary[lang].safety;
    await render(lang, <BlockedPeople people={people} />);
    expect([...container.querySelectorAll(".blocked-name")].map((n) => n.textContent)).toEqual(["Bob", "Carla"]);
    await click(container.querySelector(`button[aria-label="${s.unblock} Bob"]`));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/blocks/u-bob");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
    expect([...container.querySelectorAll(".blocked-name")].map((n) => n.textContent)).toEqual(["Carla"]);
    expect(refresh).toHaveBeenCalled();
  });

  it("says so when nobody is blocked", async () => {
    await render("en", <BlockedPeople people={[]} />);
    expect(container.textContent).toContain("You have not blocked anyone.");
    expect(container.querySelector(".blocked-list")).toBeNull();
  });

  it("keeps the person on the list when the server refuses", async () => {
    fetchMock.mockImplementation(async () => refused("Internal server error", 500));
    await render("sv", <BlockedPeople people={people} />);
    await click(container.querySelector('button[aria-label="Avblockera Bob"]'));
    expect(container.querySelectorAll(".blocked-item")).toHaveLength(2);
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Internt serverfel");
  });
});

describe("the safety strings", () => {
  it("gives Swedish its own words for every reason", () => {
    for (const key of Object.keys(dictionary.en.safety.reasons)) {
      expect(dictionary.sv.safety.reasons[key]).toBeTruthy();
      expect(dictionary.sv.safety.reasons[key]).not.toBe(dictionary.en.safety.reasons[key]);
    }
  });

  it("renders to static markup without a provider: nobody is blocked", () => {
    const html = renderToStaticMarkup(
      <I18nProvider lang="en">
        <DebugProvider>
          <List />
        </DebugProvider>
      </I18nProvider>,
    );
    expect(html).toContain("a rude thing from Bob");
  });
});
