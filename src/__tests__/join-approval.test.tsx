// The approval switch and the list of the people waiting, in a server's settings: the switch is PUT, Accept and Refuse are POSTed
// with the person's id, a decided person leaves the list, and a refusal of the server shows as an error in the language of the page.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import JoinApproval, { type PendingPerson } from "@/components/server/JoinApproval";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();
const people: PendingPerson[] = [
  { userId: "u-eve", name: "Eve", avatarId: null, requestedAt: "2026-12-15T10:00:00.000Z" },
  { userId: "u-fay", name: "Fay", avatarId: null, requestedAt: "2026-12-15T11:00:00.000Z" },
];

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (required: boolean, pending: PendingPerson[], lang: "en" | "sv" = "en") =>
  act(() => {
    root.render(
      <I18nProvider lang={lang}>
        <JoinApproval serverId="s1" requireApproval={required} pending={pending} />
      </I18nProvider>,
    );
  });
const click = async (el: Element | null) => {
  await act(async () => {
    (el as HTMLElement).click();
  });
};
const byLabel = (label: string) => container.querySelector(`[aria-label="${label}"]`);
const body = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);

describe("the switch", () => {
  it("shows the state the server has and PUTs the other one", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    show(false, []);
    const sw = container.querySelector('[role="switch"]')!;
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await click(sw);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/servers/s1/join-approval");
    expect(fetchMock.mock.calls[0][1].method).toBe("PUT");
    expect(body()).toEqual({ required: true });
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("stays as it was and says so when the server refuses", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "Forbidden: Only owners and moderators can ask for approval" }) });
    show(true, []);
    const sw = container.querySelector('[role="switch"]')!;
    await click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });
});

describe("the people waiting", () => {
  it("lists them with a count, and says nobody waits when the list is empty", () => {
    show(true, people);
    expect(container.querySelectorAll(".join-request")).toHaveLength(2);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(dictionary.en.serverSettings.approvalPending(2));
    act(() => root.unmount());
    root = createRoot(container);
    show(true, []);
    expect(container.querySelector(".join-requests")).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(dictionary.en.serverSettings.approvalPending(0));
  });

  it.each([["Accept", "accept"], ["Refuse", "refuse"]] as const)("%s is POSTed with the person's id and takes them off the list", async (label, decision) => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    show(true, people);
    await click(byLabel(`${label} Eve`));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/servers/s1/join-requests/u-eve");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(body()).toEqual({ decision });
    expect(container.textContent).not.toContain("Eve");
    expect(container.textContent).toContain("Fay");
  });

  it("keeps the person on the list and shows the error when the decision fails", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    show(true, people, "sv");
    await click(byLabel("Godkänn Eve"));
    expect(container.textContent).toContain("Eve");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(dictionary.sv.serverSettings.approvalFailed);
  });
});
