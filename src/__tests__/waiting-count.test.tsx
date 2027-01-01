// The count of people who wait to be let into a server, where an owner or a moderator already looks: on the server's row in the list, under its
// name on its page, and on its tile in the phone's rail. It leads to the place where they are approved, follows the person's own stream, and
// is not there for a guest or while nobody waits. And what the person who waits reads once their encryption is set up.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerRail from "@/components/chat/ServerRail";
import JoinWait from "@/components/e2ee/JoinWait";
import ServersList, { type ServerSummary } from "@/components/ServersList";
import WaitingLink from "@/components/server/WaitingLink";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: () => {}, replace: () => {}, refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
type Listener = (signal: unknown) => void;
const stream = vi.hoisted(() => {
  const listeners = new Set<(signal: unknown) => void>();
  return { listeners, value: { enabled: true, reconnecting: false, subscribe: (l: (signal: unknown) => void) => (listeners.add(l), () => void listeners.delete(l)) } };
});
vi.mock("@/components/direct/DirectProvider", () => ({ useDirect: () => stream.value }));
const tell = (serverId: string, waiting: number) => act(async () => [...stream.listeners].forEach((l: Listener) => l({ type: "join.waiting", serverId, waiting })));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const show = (lang: Lang, node: ReactNode) => act(async () => root.render(<I18nProvider lang={lang}>{node}</I18nProvider>));
const link = () => container.querySelector<HTMLAnchorElement>(".waiting-link");

const row = (role: string, over: Partial<ServerSummary> = {}): ServerSummary => ({ id: `s-${role}`, name: `Server ${role}`, isRestricted: false, memberCount: 3, role, encrypted: true, ...over });

describe("the server list", () => {
  it.each(["en", "sv"] as const)("says how many wait and leads to where they are let in (%s)", async (lang) => {
    await show(lang, <ServersList initialServers={[row("OWNER", { waiting: 2 }), row("MODERATOR", { waiting: 0 }), row("GUEST")]} firstName="Me" />);
    expect(container.querySelectorAll(".waiting-link")).toHaveLength(1);
    expect(link()!.textContent).toBe(dictionary[lang].servers.waiting(2));
    expect(link()!.getAttribute("href")).toBe(`${lang === "en" ? "/en" : ""}/servers/s-OWNER/settings#approval-heading`);
  });

  it("follows the stream, and takes no number for a server where the person lets nobody in", async () => {
    await show("en", <ServersList initialServers={[row("OWNER", { waiting: 0 }), row("GUEST")]} firstName="Me" />);
    expect(link()).toBeNull();
    await tell("s-OWNER", 1);
    expect(link()!.textContent).toBe(dictionary.en.servers.waiting(1));
    await tell("s-GUEST", 4);
    expect(container.querySelectorAll(".waiting-link")).toHaveLength(1);
    await tell("s-OWNER", 0);
    expect(link()).toBeNull();
  });
});

describe("the server's page", () => {
  it("has the line for an owner or a moderator, and never for a guest", async () => {
    await show("sv", <WaitingLink serverId="s1" waiting={3} />);
    expect(link()!.textContent).toBe("3 väntar på att släppas in");
    await show("sv", <WaitingLink serverId="s1" waiting={null} />);
    expect(link()).toBeNull();
    await tell("s1", 5);
    expect(link()).toBeNull();
  });

  it("lets a page that is made again win over what the stream said before", async () => {
    await show("en", <WaitingLink serverId="s1" waiting={1} />);
    await tell("s1", 4);
    await show("en", <WaitingLink serverId="s1" waiting={2} />);
    expect(link()!.textContent).toBe(dictionary.en.servers.waiting(2));
  });
});

describe("the rail", () => {
  it("has the number on the server's tile, and in words for a screen reader", async () => {
    await show("en", <ServerRail servers={[{ id: "s1", name: "Crew", waiting: 1 }, { id: "s2", name: "Other" }]} activeId="s2" />);
    expect([...container.querySelectorAll(".rail-badge")].map((b) => b.textContent)).toEqual(["1"]);
    expect(container.querySelector('a[href$="/servers/s1"]')!.textContent).toContain(dictionary.en.servers.waiting(1));
  });
});

describe("the page of somebody who waits, with the encryption set up", () => {
  const client = { people: { mine: async () => "12345 67890 12345 67890" } };
  it.each(["en", "sv"] as const)("says that it is done, that a yes is left, and which digits to read out, and leads in when the yes comes (%s)", async (lang) => {
    const t = dictionary[lang].invite;
    await show(lang, <JoinWait client={client as never} subscribe={stream.value.subscribe as never} />);
    expect(container.querySelector("h3")!.textContent).toBe(t.readyTitle);
    expect(container.textContent).toContain(t.readyText);
    expect(container.querySelector("[data-own-identity]")!.textContent).toBe("12345 67890 12345 67890");
    await act(async () => [...stream.listeners].forEach((l) => l({ type: "e2ee.join.approved", serverId: "s7" })));
    expect(container.querySelector("h3")!.textContent).toBe(t.letInTitle);
    expect(container.querySelector("a.btn")!.getAttribute("href")).toBe(`${lang === "en" ? "/en" : ""}/servers/s7`);
  });

  it("reads the page again when the stream comes back, and leads to the server that let them in meanwhile", async () => {
    const wait = (letInto: string | null) => <JoinWait client={client as never} subscribe={stream.value.subscribe as never} letInto={letInto} />;
    await show("en", wait(null));
    router.refresh.mockClear();
    await act(async () => [...stream.listeners].forEach((l) => l({ type: "connected" })));
    expect(router.refresh).toHaveBeenCalledTimes(1);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(router.refresh).toHaveBeenCalledTimes(2);
    await show("en", wait("s8"));
    expect(container.querySelector("h3")!.textContent).toBe(dictionary.en.invite.letInTitle);
    expect(container.querySelector("a.btn")!.getAttribute("href")).toBe("/en/servers/s8");
    await act(async () => [...stream.listeners].forEach((l) => l({ type: "connected" })));
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });
});
