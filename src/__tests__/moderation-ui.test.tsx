// The moderation actions in the browser: the member list (who is offered Time out, Ban and Remove, the form with its reason,
// what is sent, how a time-out ends by itself), the removal of someone else's message with a reason, and the composer of a
// member who is timed out, in both languages.
import { useState } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupPeopleProvider, useShowGroup, type GroupView } from "@/components/chat/GroupPeople";
import MembersList from "@/components/chat/MembersList";
import MessageList from "@/components/chat/MessageList";
import ChatContainer, { type ClientMessage } from "@/components/chat/ChatContainer";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));

type Role = "OWNER" | "MODERATOR" | "GUEST";
const alice = { id: "u-alice", name: "Alice" }; // owner
const carla = { id: "u-carla", name: "Carla" }; // moderator
const erin = { id: "u-erin", name: "Erin" }; // moderator
const bob = { id: "u-bob", name: "Bob" }; // guest
const dmitri = { id: "u-dmitri", name: "Dmitri" }; // guest
const roster: { user: { id: string; name: string }; role: Role }[] = [
  { user: alice, role: "OWNER" },
  { user: carla, role: "MODERATOR" },
  { user: erin, role: "MODERATOR" },
  { user: bob, role: "GUEST" },
  { user: dmitri, role: "GUEST" },
];
const members = roster.map(({ user, role }) => ({ id: `m-${user.id}`, role, user }));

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
const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

async function render(lang: Lang, ui: React.ReactNode, { debug = false } = {}) {
  localStorage.setItem("debug-mode", String(debug));
  await act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <DebugProvider>
          <PresenceProvider>{ui}</PresenceProvider>
        </DebugProvider>
      </I18nProvider>,
    ),
  );
}

const list = (viewer: { id: string }, role: Role, extra: { timeouts?: Record<string, string> } = {}) => (
  <MembersList members={members} currentUserId={viewer.id} currentUserRole={role} serverId="s1" {...extra} />
);
const rowOf = (name: string) => [...container.querySelectorAll<HTMLElement>(".member-item")].find((i) => i.querySelector(".member-name")!.textContent === name)!;
const openRow = (name: string) => click(rowOf(name).querySelector(".member-row"));
const clickable = () => [...container.querySelectorAll(".member-item")].filter((i) => i.querySelector(".member-row.clickable")).map((i) => i.querySelector(".member-name")!.textContent);
const actionsOf = (name: string) => [...rowOf(name).querySelectorAll(".member-moderation button")].map((b) => b.textContent!.trim());

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ok());
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("confirm", vi.fn(() => true));
  vi.stubGlobal("alert", vi.fn());
  HTMLElement.prototype.scrollTo = vi.fn() as never;
  if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (value: string) => value });
  localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a removal in a server on end-to-end encryption", () => {
  const putOut = vi.fn(async () => undefined);
  const view: GroupView = { serverId: "s1", viewerId: alice.id, people: [], held: false, members: [], load: async () => [], recognise: async () => undefined, putOut };
  function Workspace() {
    useShowGroup(view);
    return null;
  }
  const page = () =>
    render(
      "en",
      <GroupPeopleProvider>
        <Workspace />
        {list(alice, "OWNER")}
      </GroupPeopleProvider>,
    );
  const moderate = async (action: string, reason: string) => {
    await openRow("Bob");
    await click(buttonWithText(action, rowOf("Bob")));
    const form = rowOf("Bob").querySelector<HTMLFormElement>(".member-form")!;
    await type(form.querySelector<HTMLInputElement>("input[type=text]")!, reason);
    await submit(form);
    await flush();
  };
  beforeEach(() => putOut.mockClear());

  it.each(["Remove", "Ban"])("(%s) tells this person's device, so that their approval goes too, once the server has done it", async (action) => {
    await page();
    await moderate(action, "spam");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(putOut).toHaveBeenCalledExactlyOnceWith(bob.id);
  });

  it("tells it nothing when the server refused, or for a time-out", async () => {
    fetchMock.mockResolvedValueOnce(refused("Forbidden"));
    await page();
    await moderate("Remove", "spam");
    fetchMock.mockResolvedValueOnce(ok({ timeout: { until: new Date(Date.now() + 60_000).toISOString() } }));
    await page();
    await click(rowOf("Bob").querySelector(".member-row"));
    await moderate("Time out", "spam");
    expect(putOut).not.toHaveBeenCalled();
  });
});

describe("who the member list offers the actions to (the ladder)", () => {
  it("offers an owner Time out, Ban and Remove on every member but themselves", async () => {
    await render("en", list(alice, "OWNER"));
    expect(clickable()).toEqual(["Carla", "Erin", "Bob", "Dmitri"]);
    await openRow("Carla");
    expect(actionsOf("Carla")).toEqual(["Time out", "Ban", "Remove"]);
  });

  it("offers a moderator the actions on the guests only: not on the other moderator, the owner or themselves", async () => {
    await render("en", list(carla, "MODERATOR"));
    expect(clickable()).toEqual(["Bob", "Dmitri"]);
    await openRow("Bob");
    expect(actionsOf("Bob")).toEqual(["Time out", "Ban", "Remove"]);
  });

  it("offers a guest nothing", async () => {
    await render("en", list(bob, "GUEST"));
    expect(clickable()).toEqual([]);
    expect(container.querySelector(".member-moderation")).toBeNull();
  });

  it("shows the buttons a role lacks in the debug mode, marked as blocked, for the server to refuse", async () => {
    await render("en", list(carla, "MODERATOR"), { debug: true });
    expect(clickable()).toContain("Erin");
    await openRow("Erin");
    const ban = buttonWithText("Ban", rowOf("Erin"))!;
    expect(ban.getAttribute("title")).toBe(dictionary.en.members.blocked);
    // Never on oneself
    expect(clickable()).not.toContain("Carla");
  });

  it("has the chevron as a button that names the member, says whether the actions are open and toggles them once a press", async () => {
    await render("en", list(alice, "OWNER"));
    const chevron = () => rowOf("Bob").querySelector<HTMLButtonElement>("button.member-chevron")!;
    expect(chevron().type).toBe("button");
    expect(chevron().getAttribute("aria-label")).toBe("Actions for Bob");
    expect(chevron().getAttribute("aria-expanded")).toBe("false");

    // Were the press to reach the row too, the actions would close again at once
    await click(chevron());
    expect(chevron().getAttribute("aria-expanded")).toBe("true");
    expect(actionsOf("Bob")).toEqual(["Time out", "Ban", "Remove"]);
    await click(chevron());
    expect(chevron().getAttribute("aria-expanded")).toBe("false");
    expect(rowOf("Bob").querySelector(".member-actions")).toBeNull();

    // No button where there is nothing to open
    expect(rowOf("Alice").querySelector("button.member-chevron")).toBeNull();
  });

  it.each([
    ["en", "Change the role of Bob"],
    ["sv", "Ändra rollen för Bob"],
  ] as const)("names the role menu after the member, not by its title alone (%s)", async (lang, name) => {
    await render(lang, list(alice, "OWNER"));
    await openRow("Bob");
    expect(rowOf("Bob").querySelector("select.member-role-select")!.getAttribute("aria-label")).toBe(name);
  });

  it("speaks Swedish", async () => {
    await render("sv", list(alice, "OWNER"));
    expect(rowOf("Bob").querySelector("button.member-chevron")!.getAttribute("aria-label")).toBe("Åtgärder för Bob");
    await openRow("Bob");
    expect(actionsOf("Bob")).toEqual(["Tysta", "Bannlys", "Ta bort"]);
  });
});

describe("a ban from the member list", () => {
  const reasonField = () => container.querySelector<HTMLInputElement>(".member-form input[type=text]")!;
  const form = () => container.querySelector<HTMLFormElement>(".member-form")!;

  it("asks for a reason and sends nothing without one", async () => {
    await render("en", list(alice, "OWNER"));
    await openRow("Bob");
    await click(buttonWithText("Ban", rowOf("Bob")));
    expect(container.querySelector(".member-form label")!.textContent).toBe("Reason");

    await submit(form());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector("[role=alert]")!.textContent).toBe(dictionary.en.moderation.reasonRequired);
    expect(clickable()).toContain("Bob");
  });

  it("posts the reason to the ban route and takes the member out of the list", async () => {
    await render("en", list(alice, "OWNER"));
    await openRow("Bob");
    await click(buttonWithText("Ban", rowOf("Bob")));
    await type(reasonField(), "  Posting the invite everywhere  ");
    expect(buttonWithText("Ban Bob")).not.toBeNull();
    await submit(form());
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/servers/s1/members/m-u-bob/ban");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ reason: "Posting the invite everywhere" });
    expect(clickable()).not.toContain("Bob");
    expect(container.textContent).not.toContain("Bob");
  });

  it("keeps the member and shows the answer, in Swedish, when the server refuses", async () => {
    fetchMock.mockResolvedValue(refused("Forbidden: You do not have permission to ban this member"));
    await render("sv", list(alice, "OWNER"));
    await openRow("Bob");
    await click(buttonWithText("Bannlys", rowOf("Bob")));
    await type(reasonField(), "Spam");
    await submit(form());
    await flush();
    expect(container.querySelector("[role=alert]")!.textContent).toBe("Förbjudet: du har inte behörighet att bannlysa den här medlemmen");
    expect(clickable()).toContain("Bob");
  });

  it("can be cancelled without sending", async () => {
    await render("en", list(alice, "OWNER"));
    await openRow("Bob");
    await click(buttonWithText("Ban", rowOf("Bob")));
    await click(buttonWithText("Cancel", rowOf("Bob")));
    expect(container.querySelector(".member-form")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a kick from the member list", () => {
  it("may go without a reason, and sends none", async () => {
    await render("en", list(alice, "OWNER"));
    await openRow("Bob");
    await click(buttonWithText("Remove", rowOf("Bob")));
    expect(container.querySelector(".member-form label")!.textContent).toBe("Reason (optional)");
    await submit(container.querySelector<HTMLFormElement>(".member-form")!);
    await flush();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/servers/s1/members/m-u-bob");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
    expect(clickable()).not.toContain("Bob");
  });

  it("sends the reason when there is one", async () => {
    await render("en", list(alice, "OWNER"));
    await openRow("Dmitri");
    await click(buttonWithText("Remove", rowOf("Dmitri")));
    await type(container.querySelector<HTMLInputElement>(".member-form input[type=text]")!, "Joined by mistake");
    await submit(container.querySelector<HTMLFormElement>(".member-form")!);
    await flush();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ reason: "Joined by mistake" });
  });
});

describe("a time-out from the member list", () => {
  const lengthField = () => container.querySelector<HTMLSelectElement>(".member-form select")!;
  const reasonField = () => container.querySelector<HTMLInputElement>(".member-form input[type=text]")!;

  it("offers a minute to a week, one hour first, and sends the length in seconds with the reason", async () => {
    await render("en", list(alice, "OWNER"));
    await openRow("Bob");
    await click(buttonWithText("Time out", rowOf("Bob")));
    expect([...lengthField().options].map((o) => o.textContent)).toEqual(["1 minute", "5 minutes", "10 minutes", "1 hour", "1 day", "1 week"]);
    expect(lengthField().value).toBe("3600");

    await type(lengthField(), "86400");
    await type(reasonField(), "Cool off");
    fetchMock.mockResolvedValue(ok({ timeout: { userId: "u-bob", until: new Date(Date.now() + 86_400_000).toISOString(), reason: "Cool off" } }));
    await submit(container.querySelector<HTMLFormElement>(".member-form")!);
    await flush();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/servers/s1/members/m-u-bob/timeout");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({ durationSeconds: 86400, reason: "Cool off" });
    // The member stays, now marked
    expect(clickable()).toContain("Bob");
    expect(rowOf("Bob").querySelector(".member-timeout-badge")!.textContent).toContain("Timed out until");
  });

  it("marks who is timed out when the page is made, and lifts it from the list", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-14T12:00:00.000Z"));
    await render("en", list(alice, "OWNER", { timeouts: { "u-bob": "2026-12-14T13:00:00.000Z" } }));
    await openRow("Bob");
    expect(rowOf("Bob").querySelector(".member-timeout-badge")).not.toBeNull();
    expect(rowOf("Dmitri").querySelector(".member-timeout-badge")).toBeNull();

    await click(buttonWithText("Lift time-out", rowOf("Bob")));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/servers/s1/members/m-u-bob/timeout");
    expect(init.method).toBe("DELETE");
    expect(rowOf("Bob").querySelector(".member-timeout-badge")).toBeNull();
  });

  it("is dropped from the list when its time passes, by one timer set for that moment", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-14T12:00:00.000Z"));
    await render("en", list(alice, "OWNER", { timeouts: { "u-bob": "2026-12-14T12:10:00.000Z" } }));
    await openRow("Bob");
    expect(rowOf("Bob").querySelector(".member-timeout-badge")).not.toBeNull();

    await act(async () => void (await vi.advanceTimersByTimeAsync(9 * 60_000)));
    expect(rowOf("Bob").querySelector(".member-timeout-badge")).not.toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000 + 1)));
    expect(rowOf("Bob").querySelector(".member-timeout-badge")).toBeNull();
    // Nothing is left to fire: it does not check again
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
  });
});

// --- removing a message with a reason ---

const asMember = (user: { id: string; name: string }, role: Role) => ({ id: `m-${user.id}`, role, user });
function message(id: string, author: { user: { id: string; name: string }; role: Role } | null, minute: number): ClientMessage {
  return {
    id,
    clientId: `client-${id}`,
    content: `text of ${id}`,
    sentAt: new Date(Date.UTC(2026, 11, 14, 10, 0, minute)).toISOString(),
    sequence: 1,
    status: "SENT",
    serverId: "s1",
    channelId: "c1",
    member: author ? asMember(author.user, author.role) : null,
    replyToId: null,
    replyTo: null,
    replyToDeleted: false,
    editedAt: null,
    reactions: [],
  };
}
const messages: ClientMessage[] = [
  message("from-alice", { user: alice, role: "OWNER" }, 1),
  message("from-carla", { user: carla, role: "MODERATOR" }, 2),
  message("from-bob", { user: bob, role: "GUEST" }, 3),
  message("from-nobody", null, 4),
];

function Harness({ viewer, role, canPin }: { viewer: { id: string; name: string }; role: Role; canPin?: boolean }) {
  const [list, setList] = useState(messages);
  const [more, setMore] = useState(false);
  return (
    <MessageList
      serverId="s1"
      channelId="c1"
      messages={list}
      setMessages={setList}
      loaded
      hasMoreMessages={more}
      setHasMoreMessages={setMore}
      reconnecting={false}
      onRetry={async () => {}}
      lastReadMessageId={null}
      setLastReadMessageId={() => {}}
      currentMember={{ id: `m-${viewer.id}`, role: role as never, user: viewer }}
      names={new Map()}
      onAtBottomChange={() => {}}
      canPost
      canPin={canPin}
      onReply={() => {}}
      replyingToId={null}
      onCancelReply={() => {}}
    />
  );
}
const item = (id: string) => container.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
const hover = (id: string) => act(async () => void item(id)!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
const deleteButton = (id: string) => item(id)?.querySelector<HTMLButtonElement>("button[aria-label='Delete message']") ?? null;
const canDelete = async (id: string) => {
  await hover(id);
  return deleteButton(id) !== null;
};

describe("who is offered the removal of a message (the ladder)", () => {
  it("offers an owner every message but their own, which they have too, and what nobody wrote", async () => {
    await render("en", <Harness viewer={alice} role="OWNER" />);
    for (const id of ["from-alice", "from-carla", "from-bob", "from-nobody"]) expect(await canDelete(id), id).toBe(true);
  });

  it("offers a moderator the guest's message and what nobody wrote, and not the other moderator's or the owner's", async () => {
    await render("en", <Harness viewer={erin} role="MODERATOR" />);
    expect(await canDelete("from-bob")).toBe(true);
    expect(await canDelete("from-nobody")).toBe(true);
    expect(await canDelete("from-carla")).toBe(false);
    expect(await canDelete("from-alice")).toBe(false);
  });

  it("offers a guest only their own", async () => {
    await render("en", <Harness viewer={bob} role="GUEST" />);
    expect(await canDelete("from-bob")).toBe(true);
    expect(await canDelete("from-carla")).toBe(false);
    expect(await canDelete("from-nobody")).toBe(false);
  });
});

describe("a refused pin", () => {
  const pinButton = (id: string) => item(id)!.querySelector<HTMLButtonElement>("button[aria-label='Pin message']")!;
  const limit = { ok: false, status: 409, json: async () => ({ error: "pin_limit", limit: 50 }) };
  const pressPin = async (id: string) => {
    await hover(id);
    await click(pinButton(id));
    await flush();
  };
  // React makes its mouseleave out of mouseout
  const leave = (id: string) => act(async () => void item(id)!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })));

  it("says why under the buttons of the message that was pressed, not at the top of the list", async () => {
    fetchMock.mockResolvedValue(limit);
    await render("en", <Harness viewer={carla} role="MODERATOR" canPin />);
    await pressPin("from-bob");

    const alerts = [...container.querySelectorAll("[role=alert]")];
    expect(alerts.map((a) => a.textContent)).toEqual([dictionary.en.pins.limitReached(50)]);
    expect(alerts[0].closest(".message-actions")).not.toBeNull();
    expect(alerts[0].closest("[data-message-id]")).toBe(item("from-bob"));
  });

  it("stays while the pointer is elsewhere and goes after a few seconds, the buttons with it", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(refused("Forbidden: Only the owner and moderators pin messages"));
    await render("en", <Harness viewer={carla} role="MODERATOR" canPin />);
    await hover("from-bob");
    await click(pinButton("from-bob"));
    await leave("from-bob");
    expect(item("from-bob")!.querySelector("[role=alert]")!.textContent).toBe("Forbidden: Only the owner and moderators pin messages");

    await act(async () => void vi.advanceTimersByTime(4000));
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(item("from-bob")!.querySelector(".message-actions")).toBeNull();
  });

  it("opens above the buttons when the list ends before the note would", async () => {
    // jsdom lays nothing out: the note reaches below the list's end
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: 0, bottom: this.classList.contains("message-refusal") ? 640 : 600 } as DOMRect;
    });
    fetchMock.mockResolvedValue(limit);
    await render("en", <Harness viewer={carla} role="MODERATOR" canPin />);
    await pressPin("from-bob");
    expect(container.querySelector(".message-refusal")!.classList.contains("is-above")).toBe(true);
    vi.restoreAllMocks();
  });
});

describe("removing a message", () => {
  const reasonField = () => container.querySelector<HTMLInputElement>(".message-remove-form input")!;

  it("asks a moderator for a reason before it removes someone else's message, and sends it", async () => {
    await render("en", <Harness viewer={carla} role="MODERATOR" />);
    await hover("from-bob");
    await click(deleteButton("from-bob"));
    expect(globalThis.confirm).not.toHaveBeenCalled();
    expect(container.querySelector(".message-remove-form label")!.textContent).toBe(dictionary.en.moderation.removeMessageLabel);

    // Nothing to send without a reason
    const confirmButton = buttonWithText("Remove message")!;
    expect(confirmButton.disabled).toBe(true);
    await type(reasonField(), "Insults");
    expect(buttonWithText("Remove message")!.disabled).toBe(false);
    await submit(container.querySelector<HTMLFormElement>(".message-remove-form")!);
    await flush();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/servers/s1/channels/c1/messages/from-bob");
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(init.body)).toEqual({ reason: "Insults" });
    expect(item("from-bob")).toBeNull();
  });

  it("keeps the message and shows the answer when the server refuses", async () => {
    fetchMock.mockResolvedValue(refused("Forbidden: You do not have permission to delete this message"));
    await render("en", <Harness viewer={carla} role="MODERATOR" />);
    await hover("from-bob");
    await click(deleteButton("from-bob"));
    await type(reasonField(), "Insults");
    await submit(container.querySelector<HTMLFormElement>(".message-remove-form")!);
    await flush();
    expect(item("from-bob")).not.toBeNull();
    expect(globalThis.alert).toHaveBeenCalledWith("Forbidden: You do not have permission to delete this message");
  });

  it("closes the form with Escape and sends nothing", async () => {
    await render("en", <Harness viewer={carla} role="MODERATOR" />);
    await hover("from-bob");
    await click(deleteButton("from-bob"));
    await act(async () => void reasonField().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(container.querySelector(".message-remove-form")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks the author only to confirm, and sends no reason", async () => {
    await render("en", <Harness viewer={bob} role="GUEST" />);
    await hover("from-bob");
    await click(deleteButton("from-bob"));
    // The author is asked inline, not with the browser's box, and nothing is sent until they confirm
    expect(globalThis.confirm).not.toHaveBeenCalled();
    expect(container.querySelector(".message-remove-form")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    const confirmBar = item("from-bob")!.querySelector(".message-confirm")!;
    expect(confirmBar.textContent).toContain(dictionary.en.chat.confirmDelete);
    await click([...confirmBar.querySelectorAll("button")].find((b) => b.textContent === dictionary.en.chat.delete)!);
    await flush();
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
    expect(item("from-bob")).toBeNull();
  });

  it("speaks Swedish", async () => {
    await render("sv", <Harness viewer={carla} role="MODERATOR" />);
    await hover("from-bob");
    await click(item("from-bob")!.querySelector("button[aria-label='Radera meddelande']"));
    expect(container.querySelector(".message-remove-form label")!.textContent).toBe(dictionary.sv.moderation.removeMessageLabel);
  });
});

// --- the composer of a member who is timed out ---

describe("the composer of a member who is timed out", () => {
  const until = "2026-12-14T15:30:00.000Z";
  const chat = (timedOut: { until: string; reason: string } | null, extra: Partial<React.ComponentProps<typeof ChatContainer>> = {}) => (
    <ChatContainer
      serverId="s1"
      channelId="c1"
      currentMember={{ id: "m-u-bob", role: "GUEST", user: bob }}
      isRestricted={false}
      messages={[message("from-dmitri", { user: dmitri, role: "GUEST" }, 1)]}
      setMessages={() => {}}
      loaded
      hasMoreMessages={false}
      setHasMoreMessages={() => {}}
      reconnecting={false}
      members={[alice, bob, dmitri]}
      typingNames={[]}
      onAtBottomChange={() => {}}
      timedOut={timedOut}
      {...extra}
    />
  );

  it("shows the note with the end and the reason, and no box to write in", async () => {
    await render("en", chat({ until, reason: "Cool off" }));
    const note = container.querySelector(".notice")!.textContent!;
    expect(note).toContain("You are timed out until");
    expect(note).toContain("Reason: Cool off");
    expect(note).toContain("You can read here but cannot write until then");
    expect(container.querySelector("textarea")).toBeNull();
  });

  it.each(["en", "sv"] as const)("says it in %s", async (lang) => {
    await render(lang, chat({ until, reason: "Cool off" }));
    expect(container.querySelector(".notice")!.textContent).toContain(dictionary[lang].moderation.timedOutNotice("", "Cool off").slice(0, 12));
    expect(container.querySelector(".notice")!.textContent).toContain("Cool off");
  });

  it("takes away reply and reaction, which are posting, but keeps reading", async () => {
    await render("en", chat({ until, reason: "Cool off" }));
    const target = item("from-dmitri")!;
    await act(async () => void target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(target.querySelector("button[aria-label='Reply']")).toBeNull();
    expect(target.querySelector("button[aria-label='Add reaction']")).toBeNull();
    expect(target.textContent).toContain("text of from-dmitri");
  });

  it("is the ordinary box again without a time-out", async () => {
    await render("en", chat(null));
    expect(container.querySelector("textarea")).not.toBeNull();
    expect(container.querySelector(".notice")).toBeNull();
  });

  it("keeps the box for an encrypted channel of a switched server and replaces it with the note only for the plaintext list", async () => {
    await render("en", chat(null, { legacyFrozen: true }));
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector(".notice")!.textContent).toContain(dictionary.en.encryption.frozenNote);
    // The same switched server, written through the device: the earlier messages are read-only, what is said now is not
    const sealed = { send: vi.fn(), edit: vi.fn(), remove: vi.fn(), react: vi.fn(), older: vi.fn(), upload: vi.fn(), openFile: vi.fn() } as unknown as React.ComponentProps<typeof ChatContainer>["sealed"];
    await render("en", chat(null, { legacyFrozen: true, sealed }));
    expect(container.querySelector("textarea")).not.toBeNull();
    expect(container.textContent).not.toContain(dictionary.en.encryption.frozenNote);
  });

  it("learns of a time-out it did not know when a post is refused with its end and reason", async () => {
    const onTimedOut = vi.fn();
    fetchMock.mockResolvedValue(refused("timed_out"));
    fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "timed_out", until, reason: "Cool off" }) });
    await render("en", chat(null, { onTimedOut }));
    const box = container.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Hello");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit(container.querySelector<HTMLFormElement>("form.message-input-form")!);
    await flush();
    expect(onTimedOut).toHaveBeenCalledWith({ until, reason: "Cool off" });
  });
});
