// The invite card of a signed-in person: the secret is read from the fragment of the address and sent only in the body of a POST,
// the card says what the invite leads to before anything is joined, and every state reads as it should (a good invite, the
// invalid one, waiting for approval, a ban, already a member).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InviteRedeem from "@/components/invite/InviteRedeem";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const listeners = new Set<(signal: unknown) => void>();
const tell = (signal: unknown) => void [...listeners].forEach((listener) => listener(signal));
const direct = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/components/direct/DirectProvider", () => ({ useDirect: () => direct.value }));
direct.value = { enabled: true, reconnecting: false, subscribe: (listener: (signal: unknown) => void) => (listeners.add(listener), () => listeners.delete(listener)) };

const SECRET = "Yc5JfA8uQeAbCdEfGhIjKlMn";
let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock.mockReset();
  router.push.mockReset();
  router.replace.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  window.location.hash = `#${SECRET}`;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const show = async (lang: "en" | "sv" = "en") => {
  await act(async () => {
    root.render(
      <I18nProvider lang={lang}>
        <InviteRedeem />
      </I18nProvider>,
    );
  });
};
const press = async () => {
  await act(async () => {
    (container.querySelector("button.btn") as HTMLButtonElement).click();
  });
};
const sent = (call: number) => fetchMock.mock.calls[call] as [string, { body: string; method: string }];

describe("reading the secret", () => {
  it("takes it from the fragment and sends it in the body of a POST, never in the address", async () => {
    fetchMock.mockResolvedValue(reply({ state: "ok", serverId: "s1", serverName: "Crew", memberCount: 3, needsApproval: false }));
    await show();
    const [url, init] = sent(0);
    expect(url).toBe("/api/invites/preview");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ token: SECRET });
    for (const [address] of fetchMock.mock.calls) expect(address).not.toContain(SECRET);
  });

  it("shows the server and joins nobody until the button is pressed", async () => {
    fetchMock.mockResolvedValue(reply({ state: "ok", serverId: "s1", serverName: "Crew", memberCount: 3, needsApproval: false }));
    await show();
    expect(container.querySelector("h1")?.textContent).toBe("Crew");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("joins with a POST of the token and opens the server", async () => {
    fetchMock.mockResolvedValueOnce(reply({ state: "ok", serverId: "s1", serverName: "Crew", memberCount: 3, needsApproval: false }));
    fetchMock.mockResolvedValueOnce(reply({ outcome: "joined", serverId: "s1" }));
    await show();
    await press();
    const [url, init] = sent(1);
    expect(url).toBe("/api/servers/join");
    expect(JSON.parse(init.body)).toEqual({ token: SECRET });
    expect(router.push).toHaveBeenCalledWith("/en/servers/s1");
  });

  it("reads as the invalid card when the address holds no secret, and asks nothing", async () => {
    window.location.hash = "";
    await show();
    expect(container.querySelector("h1")?.textContent).toBe(dictionary.en.invite.badTitle);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the states", () => {
  it("shows one invalid card for an invite that does not work, in either language", async () => {
    fetchMock.mockResolvedValue(reply({ state: "invalid" }));
    await show("sv");
    expect(container.querySelector("h1")?.textContent).toBe(dictionary.sv.invite.badTitle);
    expect(container.querySelector("button.btn")).toBeNull();
  });

  it("turns the card invalid when the join finds the invite used up since", async () => {
    fetchMock.mockResolvedValueOnce(reply({ state: "ok", serverId: "s1", serverName: "Crew", memberCount: 3, needsApproval: false }));
    fetchMock.mockResolvedValueOnce(reply({ outcome: "invalid" }));
    await show();
    await press();
    expect(container.querySelector("h1")?.textContent).toBe(dictionary.en.invite.badTitle);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("says that an owner or a moderator decides when the server asks, and shows waiting after the press", async () => {
    fetchMock.mockResolvedValueOnce(reply({ state: "ok", serverId: "s1", serverName: "Crew", memberCount: 3, needsApproval: true }));
    fetchMock.mockResolvedValueOnce(reply({ outcome: "pending", serverName: "Crew" }));
    await show();
    expect(container.textContent).toContain(dictionary.en.invite.needsApprovalText);
    expect(container.textContent).toContain("TheCord is run by Konrad Dahl (contact@konradsystems.se)");
    await press();
    expect(container.querySelector("h1")?.textContent).toBe(dictionary.en.invite.pendingTitle);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("shows waiting at once to a person whose request is already in", async () => {
    fetchMock.mockResolvedValue(reply({ state: "pending", serverName: "Crew" }));
    await show();
    expect(container.querySelector("h1")?.textContent).toBe(dictionary.en.invite.pendingTitle);
  });

  it.each(["en", "sv"] as const)("leads a person with no encryption yet to its setup with one button, and says what is left once it is done (%s)", async (lang) => {
    const t = dictionary[lang].invite;
    fetchMock.mockResolvedValue(reply({ state: "pending", serverName: "Crew", encrypted: true, identity: false }));
    await show(lang);
    const buttons = [...container.querySelectorAll<HTMLAnchorElement>("a.btn")];
    expect(buttons.map((b) => [b.textContent, b.getAttribute("href")])).toEqual([[t.pendingSetUpButton, lang === "en" ? "/en/messages" : "/meddelanden"]]);
    expect(container.textContent).toContain(t.pendingSetUp("Crew"));

    // They come back to the page from setting it up
    fetchMock.mockResolvedValue(reply({ state: "pending", serverName: "Crew", encrypted: true, identity: true }));
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(container.textContent).toContain(t.pendingReady("Crew"));
    expect(container.textContent).not.toContain(t.pendingSetUpButton);
  });

  it("opens the server by itself when they have been let in, and keeps the card when a second look fails", async () => {
    fetchMock.mockResolvedValue(reply({ state: "pending", serverName: "Crew", encrypted: true, identity: true }));
    await show();
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await act(async () => void window.dispatchEvent(new Event("pageshow")));
    expect(container.querySelector("h1")?.textContent).toBe(dictionary.en.invite.pendingTitle);
    fetchMock.mockResolvedValue(reply({ state: "member", serverId: "s1" }));
    await act(async () => tell({ type: "e2ee.join.approved", serverId: "s1" }));
    expect(router.replace).toHaveBeenCalledWith("/en/servers/s1");
  });

  it("tells a banned person the reason", async () => {
    fetchMock.mockResolvedValue(reply({ state: "banned", serverName: "Crew", reason: "spam" }));
    await show();
    expect(container.querySelector("h1")?.textContent).toBe(dictionary.en.moderation.bannedTitle);
    expect(container.textContent).toContain("spam");
  });

  it("opens the server of a person who is a member already", async () => {
    fetchMock.mockResolvedValue(reply({ state: "member", serverId: "s9" }));
    await show("sv");
    expect(router.replace).toHaveBeenCalledWith("/servers/s9");
  });

  it("says so when the preview cannot be read", async () => {
    fetchMock.mockResolvedValue(reply({ error: "x" }, false));
    await show();
    expect(container.querySelector('[role="alert"] .state-text')?.textContent).toBe(dictionary.en.invite.failed);
  });

  it("shows the answer of a refused press without leaving the card", async () => {
    fetchMock.mockResolvedValueOnce(reply({ state: "ok", serverId: "s1", serverName: "Crew", memberCount: 3, needsApproval: false }));
    fetchMock.mockResolvedValueOnce(reply({ error: "Internal server error" }, false));
    await show();
    await press();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("Crew");
  });
});
