// The channel column for private channels: the lock on a private channel in both languages, the private switch and the
// picker on the form that adds a channel, and the form that changes who reads one, for the owner and for a moderator, who
// has nothing else in the menu. Guests of the server are the people a list can hold.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChannelList from "@/components/chat/ChannelList";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import type { PublicUser } from "@/lib/public-user";
import type { MemberRole } from "@prisma/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const channel = (id: string, name: string, position: number, isPrivate = false): RealtimeChannel => ({
  id,
  name,
  position,
  topic: null,
  isPrivate,
  serverId: "s1",
  createdAt: "2026-12-14T09:00:00.000Z",
});
const person = (id: string, name: string): PublicUser => ({ id, name, avatarId: null });
const members = [person("olga", "Olga"), person("mats", "Mats"), person("lina", "Lina"), person("otto", "Otto")];
const roles: Record<string, MemberRole> = { olga: "OWNER", mats: "MODERATOR", lina: "GUEST", otto: "GUEST" };
const mixed = [channel("c1", "general", 0), channel("c2", "inner-circle", 1, true), channel("c3", "assets", 2)];

describe("private channels in the channel column", () => {
  let container: HTMLDivElement;
  let root: Root;
  let onChange: ReturnType<typeof vi.fn<(next: RealtimeChannel[]) => void>>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let answers: Record<string, { status: number; body: unknown }>;

  async function mount(props: { isOwner: boolean; canManageAccess?: boolean; list?: RealtimeChannel[]; lang?: Lang }) {
    await act(async () =>
      root.render(
        <I18nProvider lang={props.lang ?? "en"}>
          <DebugProvider>
            <ChannelList
              serverId="s1"
              channels={props.list ?? mixed}
              activeId="c1"
              isOwner={props.isOwner}
              canManageAccess={props.canManageAccess}
              members={members}
              roles={roles}
              onChange={onChange}
            />
          </DebugProvider>
        </I18nProvider>,
      ),
    );
  }

  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const buttonByText = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
  const click = (el: Element | null | undefined) => act(async () => void (el as HTMLElement).click());
  const type = (el: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submit = (selector: string) =>
    act(async () => void container.querySelector(selector)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  const checkboxes = () => [...container.querySelectorAll<HTMLInputElement>(".channel-people input[type=checkbox]")];
  const names = () => [...container.querySelectorAll(".channel-person-name")].map((n) => n.textContent);
  const calls = (method: string) => fetchMock.mock.calls.filter(([, init]) => (init?.method ?? "GET") === method);

  beforeEach(() => {
    push.mockClear();
    onChange = vi.fn();
    answers = {};
    fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
      const answer = answers[`${init?.method ?? "GET"} ${path}`];
      if (!answer) return { ok: true, status: 200, json: async () => ({ success: true }) };
      return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
    });
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  describe("the lock", () => {
    it.each([
      ["en", "Private channel"],
      ["sv", "Privat kanal"],
    ] as const)("is on a private channel and only there, and a screen reader is told so in %s", async (lang, label) => {
      await mount({ isOwner: false, lang });
      const rows = [...container.querySelectorAll("li")];
      expect(rows.map((row) => row.querySelector(".channel-lock") !== null)).toEqual([false, true, false]);
      expect(rows[1].querySelector(".sr-only")!.textContent).toBe(label);
      expect(rows[0].textContent).not.toContain(label);
    });

    it("draws no lock when no channel is private", async () => {
      await mount({ isOwner: false, list: [channel("c1", "general", 0)] });
      expect(container.querySelector(".channel-lock")).toBeNull();
    });
  });

  describe("who sees controls", () => {
    it("gives a guest only their notification setting in the menu, and no way to change who reads", async () => {
      await mount({ isOwner: false });
      expect(button("Add a channel")).toBeNull();
      await click(button("Options for #general"));
      expect([...container.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toEqual(["Notifications: All messages"]);
    });

    it("gives a moderator the access item beside their notification setting on each channel, and no +", async () => {
      await mount({ isOwner: false, canManageAccess: true });
      expect(button("Add a channel")).toBeNull();
      await click(button("Options for #general"));
      expect([...container.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toEqual(["Notifications: All messages", "Who can read it"]);
    });

    it("gives the owner the item among the rest, in Swedish too", async () => {
      await mount({ isOwner: true, lang: "sv" });
      await click(button("Alternativ för #general"));
      expect([...container.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toContain("Vem som kan läsa");
    });
  });

  describe("adding a channel", () => {
    async function open(lang: Lang = "en") {
      await mount({ isOwner: true, lang });
      await click(button(lang === "en" ? "Add a channel" : "Lägg till en kanal"));
    }
    const nameField = () => container.querySelector<HTMLInputElement>("form input[type=text], form input:not([type])")!;

    it("has the switch off, so a channel is public unless the owner says otherwise", async () => {
      await open();
      const toggle = container.querySelector<HTMLButtonElement>("button[role=switch]")!;
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(checkboxes()).toHaveLength(0);
    });

    it("sends a public channel as the name alone", async () => {
      await open();
      await type(nameField(), "ideas");
      await submit("form");
      expect(calls("POST")).toHaveLength(1);
      expect(JSON.parse(calls("POST")[0][1].body)).toEqual({ name: "ideas", kind: "TEXT" });
    });

    it("offers the guests to pick from and no one else: the owner and the moderators read every channel", async () => {
      await open();
      await click(container.querySelector("button[role=switch]"));
      expect(names()).toEqual(["Lina", "Otto"]);
      expect(container.querySelector(".channel-people-count")!.textContent).toBe("0 members picked");
    });

    it("sends a private channel with the guests picked, and counts them as they are picked", async () => {
      await open();
      await type(nameField(), "backstage");
      await click(container.querySelector("button[role=switch]"));
      await click(checkboxes()[1]);
      expect(container.querySelector(".channel-people-count")!.textContent).toBe("1 member picked");
      await submit("form");
      expect(JSON.parse(calls("POST")[0][1].body)).toEqual({ name: "backstage", kind: "TEXT", isPrivate: true, userIds: ["otto"] });
    });

    it("speaks Swedish in the form", async () => {
      await open("sv");
      await click(container.querySelector("button[role=switch]"));
      expect(container.querySelector(".channel-people-legend")!.textContent).toBe("Medlemmar som kan läsa den");
      expect(container.querySelector(".channel-people-count")!.textContent).toBe("0 medlemmar valda");
      expect(container.textContent).toContain("Bara ägaren, moderatorerna och de medlemmar du väljer kan se en privat kanal.");
    });
  });

  describe("changing who reads a channel", () => {
    const open = async (name: string) => {
      await click(button(`Options for #${name}`));
      await click(buttonByText("Who can read it"));
    };

    it("loads the list of the channel and shows the guests on it picked", async () => {
      answers["GET /api/servers/s1/channels/c2/members"] = { status: 200, body: { isPrivate: true, userIds: ["lina"] } };
      await mount({ isOwner: false, canManageAccess: true });
      await open("inner-circle");
      expect(fetchMock).toHaveBeenCalledWith("/api/servers/s1/channels/c2/members", expect.objectContaining({ method: "GET" }));
      expect(container.querySelector(".channel-access-title")!.textContent).toBe("Who can read #inner-circle");
      expect(checkboxes().map((box) => box.checked)).toEqual([true, false]);
    });

    it("lets a moderator pick another guest and saves the new list, then closes the form with the channel updated", async () => {
      answers["GET /api/servers/s1/channels/c2/members"] = { status: 200, body: { isPrivate: true, userIds: ["lina"] } };
      answers["PATCH /api/servers/s1/channels/c2"] = { status: 200, body: { channel: channel("c2", "inner-circle", 1, true) } };
      await mount({ isOwner: false, canManageAccess: true });
      await open("inner-circle");
      await click(checkboxes()[1]);
      await submit(".channel-access-form");
      expect(JSON.parse(calls("PATCH")[0][1].body)).toEqual({ isPrivate: true, userIds: ["lina", "otto"] });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(container.querySelector(".channel-access-form")).toBeNull();
    });

    it("sends only the flag when the channel is made public: the list goes with it", async () => {
      answers["GET /api/servers/s1/channels/c2/members"] = { status: 200, body: { isPrivate: true, userIds: ["lina"] } };
      answers["PATCH /api/servers/s1/channels/c2"] = { status: 200, body: { channel: channel("c2", "inner-circle", 1, false) } };
      await mount({ isOwner: false, canManageAccess: true });
      await open("inner-circle");
      await click(container.querySelector("button[role=switch]"));
      expect(checkboxes()).toHaveLength(0);
      await submit(".channel-access-form");
      expect(JSON.parse(calls("PATCH")[0][1].body)).toEqual({ isPrivate: false });
    });

    it("does not offer the last public channel to be made private, and says why", async () => {
      answers["GET /api/servers/s1/channels/c1/members"] = { status: 200, body: { isPrivate: false, userIds: [] } };
      await mount({ isOwner: true, list: [channel("c1", "general", 0), channel("c2", "inner-circle", 1, true)] });
      await open("general");
      expect(container.querySelector<HTMLButtonElement>("button[role=switch]")!.disabled).toBe(true);
      expect(container.querySelector(".channel-access-form")!.textContent).toContain("A server keeps at least one public channel");
    });

    it("keeps a private channel's switch open to be turned off even when it is the only private one", async () => {
      answers["GET /api/servers/s1/channels/c2/members"] = { status: 200, body: { isPrivate: true, userIds: [] } };
      await mount({ isOwner: true });
      await open("inner-circle");
      expect(container.querySelector<HTMLButtonElement>("button[role=switch]")!.disabled).toBe(false);
    });

    it("says the list could not be loaded, offers no save and sends nothing", async () => {
      answers["GET /api/servers/s1/channels/c2/members"] = { status: 500, body: { error: "Internal server error" } };
      await mount({ isOwner: true });
      await open("inner-circle");
      expect(container.querySelector(".channel-access-form [role=alert]")!.textContent).toBe("The list could not be loaded. Close this and try again.");
      expect(buttonByText("Save")!.disabled).toBe(true);
      expect(calls("PATCH")).toHaveLength(0);
    });

    it("shows the server's refusal and keeps the form open", async () => {
      answers["GET /api/servers/s1/channels/c2/members"] = { status: 200, body: { isPrivate: true, userIds: [] } };
      answers["PATCH /api/servers/s1/channels/c2"] = { status: 403, body: { error: "Forbidden: Only the server owner and the moderators can change who reads a channel" } };
      await mount({ isOwner: false, canManageAccess: true });
      await open("inner-circle");
      await submit(".channel-access-form");
      expect(container.textContent).toContain("Forbidden");
      expect(container.querySelector(".channel-access-form")).not.toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    });

    it("drops a person who is no longer a guest from what is sent", async () => {
      // otto was picked, then made a moderator: the list sent leaves him out
      answers["GET /api/servers/s1/channels/c2/members"] = { status: 200, body: { isPrivate: true, userIds: ["lina", "mats"] } };
      answers["PATCH /api/servers/s1/channels/c2"] = { status: 200, body: { channel: channel("c2", "inner-circle", 1, true) } };
      await mount({ isOwner: true });
      await open("inner-circle");
      await submit(".channel-access-form");
      expect(JSON.parse(calls("PATCH")[0][1].body)).toEqual({ isPrivate: true, userIds: ["lina"] });
    });
  });
});
