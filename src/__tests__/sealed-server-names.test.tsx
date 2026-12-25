// A server on end-to-end encryption in the places that list servers: the server list and the rail draw the name the person's device
// opens (the first letter of it in the icon), or the placeholder and a lock while it is closed, and never the row's own id; one device
// serves the page and only when a listed server is sealed; a name opened once is drawn at once by the next place that lists it; and
// where there is no device (the main origin) the placeholder stands. A mention's notification and the dictionary's words are checked too.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServersList from "@/components/ServersList";
import ServerRail from "@/components/chat/ServerRail";
import SealedNamesDevice from "@/components/chat/SealedNamesDevice";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import type { ServerSummary } from "@/lib/chat-page-data/types";
import type { E2eeClient } from "@/lib/e2ee/client";
import { mentionNotification } from "@/lib/notifications";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }), usePathname: () => "/servers" }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/direct/DirectProvider", () => ({ useDirect: () => ({ enabled: true, unreadTotal: 0 }) }));
vi.mock("@/components/chat/Panels", () => ({ usePanels: () => ({ show: () => undefined, panel: "chat" }) }));
vi.mock("@/components/InviteControls", () => ({ default: () => null }));
vi.mock("@/components/JoinInvite", () => ({ default: () => null }));
vi.mock("@/components/useMentionTitle", () => ({ useMentionTitle: () => undefined }));

const ROW_ID = "00000000-0000-4000-8000-0000000000c1";
const row = (id: string, over: Partial<ServerSummary> = {}): ServerSummary => ({ id, name: `Plain ${id}`, isRestricted: false, memberCount: 3, role: "GUEST", unread: false, mentions: 0, last: null, ...over });
// A sealed server comes with an empty name: the row's id is never sent in its place
const sealedRow = (id: string, sealed: string, over: Partial<ServerSummary> = {}) => row(id, { name: "", nameSealed: sealed, ...over });

/** A device that opens each sealed name the test lists; `opened` counts the calls. */
function device(names: Record<string, string>) {
  const serverName = vi.fn(async (id: string) => names[id] ?? null);
  return { client: { state: "ready", names: { serverName }, close: vi.fn() } as unknown as E2eeClient, serverName };
}

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? "";
async function settle() {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}
const list = (servers: ServerSummary[], lang: Lang, open?: (profile: string) => Promise<E2eeClient>) =>
  act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <SealedNamesDevice needed={servers.some((s) => s.nameSealed)} profile="u-me" openDevice={open}>
          <ServersList initialServers={servers} firstName="Me" />
        </SealedNamesDevice>
      </I18nProvider>,
    ),
  );
const marks = () => [...host.querySelectorAll(".server-mark")].map((m) => ({ text: m.textContent, lock: !!m.querySelector("svg") }));

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the server list", () => {
  it.each(["en", "sv"] as const)("shows the placeholder and a lock for a sealed server where no device opens it (the main origin, %s), and never the row's id", async (lang) => {
    await list([sealedRow(ROW_ID, "c2VhbGVk1", { role: "OWNER" }), row("s2")], lang);
    await settle();
    expect(text()).toContain(dictionary[lang].sealedChannels.serverNameLocked);
    expect(host.querySelector(".server-row-link[data-name-locked]")?.textContent).toBe(dictionary[lang].sealedChannels.serverNameLocked);
    expect(marks()[0]).toEqual({ text: "", lock: true });
    expect(marks()[1]).toEqual({ text: "P", lock: false });
    expect(host.querySelector("button[role=switch]")?.getAttribute("aria-label")).toBe(dictionary[lang].servers.guestsReadOnlyIn(dictionary[lang].sealedChannels.serverNameLocked));
    expect(text() + host.innerHTML.replace(/href="[^"]*"/g, "")).not.toContain(ROW_ID);
  });

  it("opens the name on the person's device, draws its first letter in the icon, and never starts a device when no server is sealed", async () => {
    const d = device({ [ROW_ID]: "Design Review" });
    const open = vi.fn(async () => d.client);
    await list([row("s2")], "en", open);
    await settle();
    expect(open).not.toHaveBeenCalled();

    await list([sealedRow(ROW_ID, "c2VhbGVkMg", { role: "OWNER" }), row("s2")], "en", open);
    await settle();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("u-me");
    expect(d.serverName).toHaveBeenCalledWith(ROW_ID, "c2VhbGVkMg");
    expect(host.querySelector(".server-row-link")?.textContent).toBe("Design Review");
    expect(marks()[0]).toEqual({ text: "D", lock: false });
    expect(host.querySelector("[data-name-locked]")).toBeNull();
  });

  it("keeps the lock while the device cannot open the name (no key yet)", async () => {
    const d = device({});
    await list([sealedRow(ROW_ID, "c2VhbGVkMw")], "en", async () => d.client);
    await settle();
    expect(d.serverName).toHaveBeenCalled();
    expect(host.querySelector(".server-row-link")?.textContent).toBe(dictionary.en.sealedChannels.serverNameLocked);
    expect(marks()[0].lock).toBe(true);
  });

  it("draws a name that was opened before at once, from the page's memory, without asking the device again", async () => {
    const d = device({ [ROW_ID]: "Design Review" });
    await list([sealedRow(ROW_ID, "c2VhbGVkNA")], "en", async () => d.client);
    await settle();
    expect(host.querySelector(".server-row-link")?.textContent).toBe("Design Review");
    // Another page of the same session (here: no device at all) draws the same name in its first paint
    await act(async () => root.unmount());
    root = createRoot(host);
    await list([sealedRow(ROW_ID, "c2VhbGVkNA")], "en");
    expect(host.querySelector(".server-row-link")?.textContent).toBe("Design Review");
    expect(marks()[0]).toEqual({ text: "D", lock: false });
  });
});

describe("the rail", () => {
  const rail = (open?: (profile: string) => Promise<E2eeClient>, activeId: string | null = "s2") =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <SealedNamesDevice needed profile="u-me" openDevice={open}>
            <ServerRail
              servers={[
                { id: ROW_ID, name: "", nameSealed: "c2VhbGVkNQ", unread: true, mentions: 0 },
                { id: "s2", name: "Plain", unread: false, mentions: 0 },
              ]}
              activeId={activeId}
            />
          </SealedNamesDevice>
        </I18nProvider>,
      ),
    );
  const tiles = () => [...host.querySelectorAll(".rail-server")].map((a) => ({ title: a.getAttribute("title"), icon: a.querySelector(".rail-icon")?.textContent, lock: !!a.querySelector(".rail-icon svg") }));

  it("opens the names of the other servers on the device too, and shows a lock until it has", async () => {
    await rail();
    expect(tiles()[0]).toEqual({ title: dictionary.en.sealedChannels.serverNameLocked, icon: "", lock: true });
    expect(text()).not.toContain(ROW_ID);
    await act(async () => root.unmount());
    root = createRoot(host);
    const d = device({ [ROW_ID]: "Weekend Hikers" });
    await rail(async () => d.client);
    await settle();
    expect(tiles()[0]).toEqual({ title: "Weekend Hikers", icon: "W", lock: false });
    expect(tiles()[1].icon).toBe("P");
  });
});

describe("a notification about a server on end-to-end encryption", () => {
  it.each(["en", "sv"] as const)("names the placeholders where the event carries an empty name (%s)", (lang) => {
    const n = mentionNotification({ reason: "mention", messageId: "m1", serverId: "s1", serverName: "", channelId: "c1", channelName: "", author: { id: "u2", name: "Bob" }, text: "hi" }, dictionary[lang], lang);
    expect(n.title).toContain(dictionary[lang].sealedChannels.serverNameLocked);
    expect(n.title).toContain(dictionary[lang].sealedChannels.channelNameLocked);
  });
});
