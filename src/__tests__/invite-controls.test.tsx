// The New link button of an owner or a moderator: it asks first, calls the route once confirmed, and then shows the new
// link (and the copy button holds it). A refusal reads in the language of the page.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InviteControls from "@/components/InviteControls";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";
import { bodyOf } from "./compiled-css";
import type { E2eePhase } from "@/components/e2ee/E2eeProvider";

const device = vi.hoisted(() => ({ phase: null as unknown }));
vi.mock("@/components/e2ee/E2eeProvider", () => ({ useE2ee: () => device.phase as E2eePhase | null }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  device.phase = null;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (lang: "en" | "sv", onChange?: (state: unknown) => void) =>
  act(() => {
    root.render(
      <I18nProvider lang={lang}>
        <InviteControls serverId="srv-1" inviteCode="oldcode" onChange={onChange} />
      </I18nProvider>,
    );
  });
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
  });
};

describe("the blocks under the buttons in the stylesheet", () => {
  // The drawer's action list is a column on a phone: a flex-basis of 100% would be read as a height there and leave a
  // tall empty box, so the blocks take their width instead
  it.each([".invite-confirm", ".invite-confirm-error", ".invite-done"])("%s is as wide as its row and has no flex-basis of 100%", (selector) => {
    const body = bodyOf(selector);
    expect(body).toMatch(/width:\s*100%/);
    expect(body).not.toMatch(/flex:\s*1\s+1\s+100%/);
  });
});

describe("New link", () => {
  it("asks first and calls nothing until the answer is yes", async () => {
    show("en");
    expect(container.querySelector(".invite-confirm")).toBeNull();
    await click(button("New link"));
    expect(container.querySelector(".invite-confirm")?.textContent).toContain("The old link stops working at once.");
    await click(button("Cancel"));
    expect(container.querySelector(".invite-confirm")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offers the expiry, a week by default, and a use limit that is empty by default", async () => {
    show("en");
    await click(button("New link"));
    const select = container.querySelector(".invite-options select") as HTMLSelectElement;
    expect(select.value).toBe("7d");
    expect([...select.options].map((o) => o.value)).toEqual(["1h", "1d", "7d", "30d"]);
    expect((container.querySelector(".invite-options input") as HTMLInputElement).value).toBe("");
  });

  it("posts the defaults when nothing is changed, then shows the new link under the fragment and hands the state on", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ inviteCode: "newcode", inviteExpiresAt: "2026-12-22T12:00:00.000Z", inviteMaxUses: null, inviteUses: 0 }),
    });
    const onChange = vi.fn();
    show("sv", onChange);
    await click(button("Ny länk"));
    await click(button("Byt länk"));
    expect(fetchMock).toHaveBeenCalledWith("/api/servers/srv-1/invite/regenerate", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ expiresIn: "7d", maxUses: null });
    expect(onChange).toHaveBeenCalledWith({ inviteCode: "newcode", inviteExpiresAt: "2026-12-22T12:00:00.000Z", inviteMaxUses: null, inviteUses: 0 });
    const done = container.querySelector(".invite-done");
    expect(done?.textContent).toContain("Ny länk klar");
    expect(done?.querySelector("code")?.textContent).toBe(`${window.location.origin}/invite#newcode`);
    expect(container.querySelector(".invite-confirm")).toBeNull();
  });

  it("sends the chosen expiry and limit", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ inviteCode: "newcode", inviteExpiresAt: null, inviteMaxUses: 5, inviteUses: 0 }) });
    show("en");
    await click(button("New link"));
    const select = container.querySelector(".invite-options select") as HTMLSelectElement;
    const input = container.querySelector(".invite-options input") as HTMLInputElement;
    await act(async () => {
      const setSelect = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
      setSelect.call(select, "1d");
      select.dispatchEvent(new Event("change", { bubbles: true }));
      const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setInput.call(input, "5");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Replace link"));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ expiresIn: "1d", maxUses: 5 });
  });

  it("does not post a limit outside 1 to 1000", async () => {
    show("en");
    await click(button("New link"));
    const input = container.querySelector(".invite-options input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "5000");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Replace link").disabled).toBe(true);
    await click(button("Replace link"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("builds the English link under /en", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ inviteCode: "newcode" }) });
    show("en");
    await click(button("New link"));
    await click(button("Replace link"));
    expect(container.querySelector(".invite-done code")?.textContent).toBe(`${window.location.origin}/en/invite#newcode`);
  });

  it("shows a refusal as an error and no link", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "Forbidden: Only owners and moderators can replace the invite link" }) });
    show("sv");
    await click(button("Ny länk"));
    await click(button("Byt länk"));
    expect(container.querySelector(".invite-done")).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Förbjudet: bara ägare och moderatorer kan byta inbjudningslänken");
  });

  it("says so when no link works", () => {
    act(() => {
      root.render(
        <I18nProvider lang="en">
          <InviteControls serverId="srv-1" inviteCode={null} />
        </I18nProvider>,
      );
    });
    expect(container.querySelector(".invite-terms")?.textContent).toBe("No link works right now. Make a new one.");
  });

  it("makes a first link with no word of an old one, and asks again before it replaces it", async () => {
    act(() => {
      root.render(
        <I18nProvider lang="sv">
          <InviteControls serverId="srv-1" inviteCode={null} />
        </I18nProvider>,
      );
    });
    await click(button("Ny länk"));
    expect(container.querySelector(".invite-confirm-text")).toBeNull();
    expect(button("Byt länk")).toBeUndefined();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await click(button("Skapa länk"));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Länken skapades inte. Försök igen.");
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ inviteCode: "newcode" }) });
    await click(button("Skapa länk"));
    expect(container.querySelector(".invite-done code")?.textContent).toBe(`${window.location.origin}/invite#newcode`);
    await click(button("Ny länk"));
    expect(container.querySelector(".invite-confirm-text")).not.toBeNull();
    expect(button("Byt länk")).toBeDefined();
  });
});

describe("the link of a server whose name is sealed", () => {
  const KEY = "k".repeat(43);
  const names = { inviteKey: vi.fn(), inviteCard: vi.fn() };
  const written = vi.fn<(text: string) => Promise<void>>();
  const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });
  const showSealed = async (props: { inviteCode?: string; preview?: string } = {}) =>
    act(async () => {
      root.render(
        <I18nProvider lang="en">
          <InviteControls serverId="srv-1" inviteCode="oldcode" nameSealed="sealed-name" {...props} />
        </I18nProvider>,
      );
    });
  const copied = async () => {
    await click(button("Copy invite link"));
    return written.mock.lastCall?.[0];
  };
  beforeEach(() => {
    for (const mock of [names.inviteKey, names.inviteCard, written]) mock.mockReset();
    written.mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: written } });
    device.phase = { kind: "open", client: { names } };
  });

  it("is copied with the key this device worked out from its card, and writes nothing to the server", async () => {
    names.inviteKey.mockResolvedValue({ key: KEY, named: true });
    await showSealed({ preview: "card" });
    expect(await copied()).toBe(`${window.location.origin}/en/invite#oldcode.${KEY}`);
    expect(names.inviteKey).toHaveBeenCalledWith("srv-1", "card", "sealed-name");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gets its card here when it has none, and the key stays on the device", async () => {
    names.inviteCard.mockResolvedValue({ preview: "made", key: KEY });
    fetchMock.mockResolvedValue(reply({ inviteCode: "oldcode", invitePreview: "made" }));
    await showSealed();
    const [address, init] = fetchMock.mock.calls[0];
    expect([address, init.method, JSON.parse(init.body)]).toEqual(["/api/servers/srv-1/invite/card", "PUT", { inviteCode: "oldcode", preview: "made" }]);
    expect(await copied()).toContain(`#oldcode.${KEY}`);
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(KEY);
  });

  it("takes the key of the card another device put there first", async () => {
    names.inviteCard.mockResolvedValue({ preview: "made", key: "m".repeat(43) });
    names.inviteKey.mockResolvedValue({ key: KEY, named: true });
    fetchMock.mockResolvedValue(reply({ inviteCode: "oldcode", invitePreview: "theirs" }));
    await showSealed();
    expect(names.inviteKey).toHaveBeenCalledWith("srv-1", "theirs", "sealed-name");
    expect(await copied()).toContain(`#oldcode.${KEY}`);
  });

  it("waits for a device that is starting, and shares the link without a key when the device cannot open the name", async () => {
    device.phase = { kind: "starting" };
    await showSealed();
    expect(button("Copy invite link").disabled).toBe(true);
    device.phase = { kind: "failed", error: new Error("no storage") };
    await showSealed();
    expect(button("Copy invite link").disabled).toBe(false);
    device.phase = { kind: "open", client: { names } };
    names.inviteCard.mockResolvedValue(null);
    await showSealed();
    expect(await copied()).toMatch(/#oldcode$/);
  });

  it("says under the link when it does not show the name, and what to do about it", async () => {
    names.inviteKey.mockResolvedValue({ key: null, named: true });
    await showSealed({ preview: "card" });
    expect(container.textContent).toContain(dictionary.en.servers.inviteNoName);
    expect(await copied()).toMatch(/#oldcode$/);
    // the device cannot open the name itself, so a new link would be no better
    names.inviteKey.mockResolvedValue({ key: null, named: false });
    await showSealed({ preview: "another", inviteCode: "code2" });
    expect(container.textContent).not.toContain(dictionary.en.servers.inviteNoName);
    // a server that is not sealed yet
    device.phase = null;
    await act(async () => root.render(<I18nProvider lang="en"><InviteControls serverId="srv-1" inviteCode="code3" encrypted /></I18nProvider>));
    expect(container.textContent).toContain(dictionary.en.servers.inviteBeforeName);
  });

  it("waits for the name of a server the owner has just made, and not for ever", async () => {
    vi.useFakeTimers();
    try {
      device.phase = null;
      const fresh = (nameSealed: string | null) => act(async () => root.render(<I18nProvider lang="en"><InviteControls serverId="srv-1" inviteCode="code4" encrypted sealing nameSealed={nameSealed} /></I18nProvider>));
      await fresh(null);
      expect(button("Copy invite link").disabled).toBe(true);
      expect(container.textContent).not.toContain(dictionary.en.servers.inviteBeforeName);
      await act(async () => void vi.advanceTimersByTime(10_000));
      expect(button("Copy invite link").disabled).toBe(false);
      expect(container.textContent).toContain(dictionary.en.servers.inviteBeforeName);
      await fresh("sealed");
      expect(container.textContent).not.toContain(dictionary.en.servers.inviteBeforeName);
    } finally {
      vi.useRealTimers();
    }
  });

  it("makes a new link with a card, and shows and copies it whole", async () => {
    names.inviteKey.mockResolvedValue({ key: KEY, named: true });
    names.inviteCard.mockResolvedValue({ preview: "made", key: KEY });
    await showSealed({ preview: "card" });
    fetchMock.mockResolvedValue(reply({ inviteCode: "newcode", inviteUses: 0, invitePreview: "made" }));
    await click(button("New link"));
    await click(button("Replace link"));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ expiresIn: "7d", maxUses: null, preview: "made" });
    expect(container.querySelector(".invite-done-link")?.textContent).toMatch(new RegExp(`#newcode\\.${KEY}$`));
    expect(await copied()).toContain(`#newcode.${KEY}`);
  });
});
