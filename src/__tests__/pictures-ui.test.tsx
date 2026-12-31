// Pictures and identities in the browser, drawn with the real components in jsdom: the picture beside a message, in the
// member list, in a conversation and in the server list, with the letter as the fallback; the setting and removing of a
// picture; the server's description form; the channel's topic in the bar and in the Owner's menu; Swedish.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Avatar from "@/components/Avatar";
import MembersList from "@/components/chat/MembersList";
import MessageList from "@/components/chat/MessageList";
import ChannelList from "@/components/chat/ChannelList";
import ConversationList from "@/components/direct/ConversationList";
import ServersList, { type ServerSummary } from "@/components/ServersList";
import ServerRail from "@/components/chat/ServerRail";
import PictureControl from "@/components/settings/PictureControl";
import ServerIdentityForm from "@/components/settings/ServerIdentityForm";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { RealtimeChannel } from "@/lib/realtime/bus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh }) }));
vi.mock("@/components/direct/DirectProvider", () => ({ useDirect: () => ({ enabled: true, subscribe: () => () => undefined }) }));

const alice = { id: "u-alice", name: "Alice", avatarId: "11111111-1111-4111-8111-111111111111" };
const bob = { id: "u-bob", name: "Bob", avatarId: null };
const PICTURE = "/api/pictures/11111111-1111-4111-8111-111111111111";

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

const ok = (data: unknown = {}) => ({ ok: true, status: 200, json: async () => data });
const refused = (error: string, status = 400) => ({ ok: false, status, json: async () => ({ error }) });
const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const click = (target: Element | null | undefined) => act(async () => void target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const buttonWithText = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text) ?? null;
const submit = (selector: string) =>
  act(async () => void container.querySelector(selector)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const typeInto = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

async function render(lang: Lang, ui: React.ReactNode) {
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

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ok());
  vi.stubGlobal("fetch", fetchMock);
  refresh.mockClear();
  HTMLElement.prototype.scrollTo = vi.fn() as never;
  HTMLElement.prototype.scrollIntoView = vi.fn() as never;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("Avatar", () => {
  it("shows the first letter of the name in the circle when there is no picture", async () => {
    await render("en", <Avatar name="alice" />);
    const circle = container.querySelector(".avatar")!;
    expect(circle.textContent).toBe("A");
    expect(circle.querySelector("img")).toBeNull();
    expect(circle.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows the picture, fetched from the pictures route, with no text of its own", async () => {
    await render("en", <Avatar name="Alice" pictureId={alice.avatarId} />);
    const image = container.querySelector("img")!;
    expect(image.getAttribute("src")).toBe(PICTURE);
    expect(image.getAttribute("alt")).toBe("");
    expect(container.querySelector(".avatar")!.textContent).toBe("");
    expect(container.querySelector(".avatar")!.classList.contains("has-picture")).toBe(true);
  });

  it("falls back to the letter when the picture cannot be fetched, and tries a new picture again", async () => {
    await render("en", <Avatar name="Alice" pictureId={alice.avatarId} />);
    await act(async () => void container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".avatar")!.textContent).toBe("A");

    await render("en", <Avatar name="Alice" pictureId="22222222-2222-4222-8222-222222222222" />);
    expect(container.querySelector("img")!.getAttribute("src")).toBe("/api/pictures/22222222-2222-4222-8222-222222222222");
  });

  it("puts a name that is markup in as text, never as markup", async () => {
    await render("en", <Avatar name={'<img src=x onerror="alert(1)">'} />);
    expect(container.querySelector(".avatar")!.textContent).toBe("<");
    expect(container.querySelectorAll("img")).toHaveLength(0);
  });
});

describe("where a person's picture shows", () => {
  const message = (id: string, user: { id: string; name: string; avatarId: string | null }): ClientMessage => ({
    id,
    clientId: `client-${id}`,
    content: `text of ${id}`,
    sentAt: new Date(Date.UTC(2026, 11, 14, 10, 0, 1)).toISOString(),
    sequence: 1,
    status: "SENT",
    serverId: "s1",
    channelId: "c1",
    member: { id: `member-${user.id}`, role: "GUEST", user },
    replyToId: null,
    replyTo: null,
    replyToDeleted: false,
    editedAt: null,
    reactions: [],
  });

  function Messages({ list }: { list: ClientMessage[] }) {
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
        currentMember={{ id: "member-u-bob", role: "GUEST" as never, user: bob }}
        names={new Map()}
        onAtBottomChange={() => {}}
        canPost
        onReply={() => {}}
        replyingToId={null}
        onCancelReply={() => {}}
      />
    );
  }

  it("shows next to a message, with the letter for a person with none", async () => {
    await render("en", <Messages list={[message("m1", alice), message("m2", bob)]} />);
    const avatar = (id: string) => container.querySelector(`[data-message-id="${id}"] .message-avatar`)!;
    expect(avatar("m1").querySelector("img")!.getAttribute("src")).toBe(PICTURE);
    expect(avatar("m2").querySelector("img")).toBeNull();
    expect(avatar("m2").textContent).toBe("B");
  });

  it("shows in the member list", async () => {
    const members = [
      { id: "m-alice", role: "OWNER" as const, user: alice },
      { id: "m-bob", role: "GUEST" as const, user: bob },
    ];
    await render("en", <MembersList members={members} currentUserId="u-bob" currentUserRole="GUEST" serverId="s1" />);
    const row = (name: string) => [...container.querySelectorAll<HTMLElement>(".member-item")].find((i) => i.querySelector(".member-name")!.textContent === name)!;
    expect(row("Alice").querySelector(".member-avatar img")!.getAttribute("src")).toBe(PICTURE);
    expect(row("Bob").querySelector(".member-avatar img")).toBeNull();
    expect(row("Bob").querySelector(".member-avatar")!.textContent).toBe("B");
  });

  it("shows in the list of conversations, and a deleted account has the letter of 'Deleted user'", async () => {
    const conversations = [
      { id: "conv1", other: alice, last: null, unread: 0 },
      { id: "conv2", other: null, last: null, unread: 0 },
    ];
    await render("en", <ConversationList conversations={conversations} activeId={null} viewer={bob} now={new Date()} />);
    const rows = [...container.querySelectorAll(".direct-row")];
    expect(rows[0].querySelector("img")!.getAttribute("src")).toBe(PICTURE);
    expect(rows[1].querySelector("img")).toBeNull();
    expect(rows[1].querySelector(".direct-avatar")!.textContent).toBe("D");
  });
});

describe("where a server's icon and description show", () => {
  const row = (extra: Partial<ServerSummary> = {}): ServerSummary => ({
    id: "s1",
    name: "Crew",
    isRestricted: false,
    memberCount: 3,
    role: "OWNER",
    unread: false,
    mentions: 0,
    last: null,
    ...extra,
  });

  it("shows in the server list: the icon, and the description as plain text", async () => {
    await render("en", <ServersList initialServers={[row({ description: "A <b>place</b> for the crew", iconId: alice.avatarId }), row({ id: "s2", name: "Plain" })]} firstName="Me" />);
    const rows = [...container.querySelectorAll("li.server-row")];
    expect(rows[0].querySelector(".server-mark img")!.getAttribute("src")).toBe(PICTURE);
    const description = rows[0].querySelector(".server-row-description")!;
    expect(description.textContent).toBe("A <b>place</b> for the crew");
    expect(description.querySelector("b")).toBeNull();
    expect(rows[1].querySelector(".server-mark img")).toBeNull();
    expect(rows[1].querySelector(".server-mark")!.textContent).toBe("P");
    expect(rows[1].querySelector(".server-row-description")).toBeNull();
  });

  it("shows on the rail's tile for the server", async () => {
    await render("en", <ServerRail servers={[{ id: "s1", name: "Crew", iconId: alice.avatarId, unread: false, mentions: 0 }, { id: "s2", name: "Plain", unread: false, mentions: 0 }]} activeId="s1" />);
    const tiles = [...container.querySelectorAll(".rail-server")];
    expect(tiles[0].querySelector("img")!.getAttribute("src")).toBe(PICTURE);
    expect(tiles[1].querySelector("img")).toBeNull();
    expect(tiles[1].querySelector("[aria-hidden]")!.textContent).toBe("P");
  });
});

describe("PictureControl", () => {
  const file = (type: string, size = 100, name = "me.png") => {
    const picture = new File([new Uint8Array(Math.min(size, 10))], name, { type });
    Object.defineProperty(picture, "size", { value: size });
    return picture;
  };
  const choose = (picture: File) =>
    act(async () => {
      const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
      Object.defineProperty(input, "files", { value: [picture], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const mount = (lang: Lang = "en", pictureId: string | null = null) =>
    render(lang, <PictureControl name="Alice" pictureId={pictureId} endpoint="/api/user/avatar" field="avatarId" />);

  it("offers only the four image types to the file dialog", async () => {
    await mount();
    expect(container.querySelector<HTMLInputElement>("input[type=file]")!.accept).toBe("image/png,image/jpeg,image/gif,image/webp");
    expect(container.textContent).toContain("PNG, JPEG, GIF or WebP, up to 2 MB.");
  });

  it("sends the chosen picture as the body of a PUT, shows it and asks the page to read it again", async () => {
    fetchMock.mockResolvedValue(ok({ avatarId: "33333333-3333-4333-8333-333333333333" }));
    await mount();
    expect(container.querySelector(".avatar img")).toBeNull();
    const picture = file("image/png");
    await choose(picture);
    expect(fetchMock).toHaveBeenCalledWith("/api/user/avatar", expect.objectContaining({ method: "PUT", body: picture, credentials: "include" }));
    expect(container.querySelector(".avatar img")!.getAttribute("src")).toBe("/api/pictures/33333333-3333-4333-8333-333333333333");
    expect(container.querySelector("[role=status]")!.textContent).toBe("Picture saved");
    expect(refresh).toHaveBeenCalled();
    expect(buttonWithText("Change picture")).not.toBeNull();
  });

  it("refuses a picture over 2 MB and a file that is not an image, before sending anything", async () => {
    await mount();
    await choose(file("image/png", 2 * 1024 * 1024 + 1));
    expect(container.querySelector("[role=alert]")!.textContent).toBe("The picture is larger than 2 MB.");
    await choose(file("image/svg+xml", 100, "me.svg"));
    expect(container.querySelector("[role=alert]")!.textContent).toBe("The picture must be a png, jpeg, gif or webp image.");
    await choose(file("text/html", 100, "me.html"));
    expect(container.querySelector("[role=alert]")!.textContent).toBe("The picture must be a png, jpeg, gif or webp image.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the server's own refusal, in the language of the page", async () => {
    fetchMock.mockResolvedValue(refused("The picture must be a png, jpeg, gif or webp image", 415));
    await mount("sv");
    await choose(file("image/png"));
    expect(container.querySelector("[role=alert]")!.textContent).toBe("Bilden måste vara en png-, jpeg-, gif- eller webp-bild");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("takes the picture away with a DELETE and goes back to the letter", async () => {
    fetchMock.mockResolvedValue(ok({ avatarId: null }));
    await mount("en", alice.avatarId);
    expect(container.querySelector(".avatar img")).not.toBeNull();
    await click(buttonWithText("Remove picture"));
    expect(fetchMock).toHaveBeenCalledWith("/api/user/avatar", expect.objectContaining({ method: "DELETE" }));
    expect(container.querySelector(".avatar img")).toBeNull();
    expect(container.querySelector(".avatar")!.textContent).toBe("A");
    expect(buttonWithText("Remove picture")).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("is in Swedish", async () => {
    await mount("sv");
    expect(buttonWithText("Välj en bild")).not.toBeNull();
    expect(container.textContent).toContain("PNG, JPEG, GIF eller WebP, högst 2 MB.");
  });
});

describe("ServerIdentityForm", () => {
  const mount = (lang: Lang = "en", description: string | null = null) =>
    render(lang, <ServerIdentityForm serverId="s1" serverName="Crew" iconId={null} description={description} />);
  const field = () => container.querySelector<HTMLTextAreaElement>("textarea")!;

  it("sets the icon through the server's icon route", async () => {
    fetchMock.mockResolvedValue(ok({ iconId: "44444444-4444-4444-8444-444444444444" }));
    await mount();
    const picture = new File([new Uint8Array(4)], "icon.png", { type: "image/png" });
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
      Object.defineProperty(input, "files", { value: [picture], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/servers/s1/icon", expect.objectContaining({ method: "PUT", body: picture }));
    expect(container.querySelector(".avatar img")!.getAttribute("src")).toBe("/api/pictures/44444444-4444-4444-8444-444444444444");
  });

  it("counts the characters, saves the description with a PATCH and asks the page to read it again", async () => {
    fetchMock.mockResolvedValue(ok({ description: "For the crew" }));
    await mount();
    expect(container.textContent).toContain("0 of 240 characters");
    await typeInto(field(), "For the crew");
    expect(container.textContent).toContain("12 of 240 characters");
    await submit("form.server-identity-description");
    await flush();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/servers/s1",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ description: "For the crew" }) }),
    );
    expect(container.querySelector("form [role=status]")!.textContent).toBe("Description saved");
    expect(refresh).toHaveBeenCalled();
  });

  it("clears the description by sending an empty text", async () => {
    fetchMock.mockResolvedValue(ok({ description: null }));
    await mount("en", "Old");
    await typeInto(field(), "");
    await submit("form.server-identity-description");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ description: "" });
    expect(field().value).toBe("");
  });

  it("will not send a description over 240 characters", async () => {
    await mount();
    await typeInto(field(), "x".repeat(241));
    expect(container.textContent).toContain("241 of 240 characters");
    expect(buttonWithText("Save description")!.disabled).toBe(true);
    await submit("form.server-identity-description");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector("[role=alert]")!.textContent).toBe("Description must be 240 characters or less");
  });

  it("shows the server's refusal in Swedish", async () => {
    fetchMock.mockResolvedValue(refused("Forbidden: Only the server owner can edit settings", 403));
    await mount("sv");
    await typeInto(field(), "Hej");
    await submit("form.server-identity-description");
    await flush();
    expect(container.querySelector("[role=alert]")!.textContent).toBe("Förbjudet: bara serverns ägare kan ändra inställningarna");
    expect(container.textContent).toContain("3 av 240 tecken");
  });
});

describe("the topic of a channel", () => {
  const channel = (id: string, name: string, position: number, topic: string | null = null): RealtimeChannel => ({
    id,
    name,
    position,
    topic,
    serverId: "s1",
    createdAt: "2026-12-14T09:00:00.000Z",
  });
  const channels = [channel("c1", "general", 0), channel("c2", "critique", 1, "Share your drafts")];
  const onChange = vi.fn();
  const mount = (lang: Lang = "en") =>
    render(lang, <ChannelList serverId="s1" channels={channels} activeId="c1" isOwner onChange={onChange} />);
  const openMenu = (name: string) => click(container.querySelector(`button[aria-label="${lang(name)}"]`));
  const lang = (name: string) => `Options for #${name}`;

  beforeEach(() => onChange.mockClear());

  it("is set from the Owner's menu: the field starts empty for a channel with none, and the text goes to the channel's route", async () => {
    fetchMock.mockResolvedValue(ok({ channel: channel("c1", "general", 0, "Welcome") }));
    await mount();
    await openMenu("general");
    await click(buttonWithText("Set topic"));
    const input = container.querySelector<HTMLInputElement>("form.channel-topic-form input")!;
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("What is this channel for?");
    await typeInto(input, "Welcome");
    expect(container.querySelector(".channel-topic-count")!.textContent).toBe("7 of 120");
    await submit("form.channel-topic-form");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/servers/s1/channels/c1");
    expect(fetchMock.mock.calls[0][1].method).toBe("PATCH");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ topic: "Welcome" });
    expect(onChange.mock.calls[0][0].map((c: RealtimeChannel) => c.topic)).toEqual(["Welcome", "Share your drafts"]);
    expect(container.querySelector("form.channel-topic-form")).toBeNull();
  });

  it("is edited from the same menu: the field starts with the topic, and the item says Edit topic", async () => {
    await mount();
    await openMenu("critique");
    await click(buttonWithText("Edit topic"));
    expect(container.querySelector<HTMLInputElement>("form.channel-topic-form input")!.value).toBe("Share your drafts");
  });

  it("will not send a topic over 120 characters", async () => {
    await mount();
    await openMenu("general");
    await click(buttonWithText("Set topic"));
    await typeInto(container.querySelector<HTMLInputElement>("form.channel-topic-form input")!, "t".repeat(121));
    expect(container.querySelector(".channel-topic-count")!.classList.contains("is-over")).toBe(true);
    expect(container.querySelector<HTMLButtonElement>("form.channel-topic-form button[type=submit]")!.disabled).toBe(true);
    await submit("form.channel-topic-form");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector("[role=alert]")!.textContent).toBe("Topic must be 120 characters or less");
  });

  it("is in Swedish, with the server's refusal worded in Swedish", async () => {
    fetchMock.mockResolvedValue(refused("Topic must be 120 characters or less"));
    await mount("sv");
    await click(container.querySelector('button[aria-label="Alternativ för #general"]'));
    await click(buttonWithText("Ange ämne"));
    await typeInto(container.querySelector<HTMLInputElement>("form.channel-topic-form input")!, "Hej");
    expect(container.querySelector(".channel-topic-count")!.textContent).toBe("3 av 120");
    await submit("form.channel-topic-form");
    await flush();
    expect(container.querySelector("[role=alert]")!.textContent).toBe("Ämnet får vara högst 120 tecken");
  });
});
