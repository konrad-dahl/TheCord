// Leave server and Hand the server over: each asks first and calls nothing until the answer is yes, calls the route
// once, and reads a refusal in the language of the page; a settings form with no one to hand the server to says so.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LeaveServerButton from "@/components/LeaveServerButton";
import ServerTransferForm from "@/components/settings/ServerTransferForm";
import { I18nProvider } from "@/i18n/I18nProvider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock.mockReset();
  router.push.mockReset();
  router.refresh.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (lang: "en" | "sv", node: React.ReactNode) => act(() => root.render(<I18nProvider lang={lang}>{node}</I18nProvider>));
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
  });
};
const reply = (status: number, body: unknown) => fetchMock.mockResolvedValue({ ok: status < 400, status, json: async () => body });

describe("Leave server", () => {
  const leave = (lang: "en" | "sv") => show(lang, <LeaveServerButton serverId="s1" serverName="Crew" memberId="m1" />);

  it("asks first, then deletes the person's own member row and goes to the server list", async () => {
    reply(200, { success: true });
    leave("en");
    await click(button("Leave server"));
    expect(container.querySelector(".invite-confirm")?.textContent).toContain("Leave Crew?");
    expect(fetchMock).not.toHaveBeenCalled();
    await click(button("Leave"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/servers/s1/members/m1", expect.objectContaining({ method: "DELETE" }));
    expect(router.push).toHaveBeenCalledWith("/en/servers");
  });

  it("changes nothing when the answer is no", async () => {
    leave("sv");
    await click(button("Lämna server"));
    expect(container.querySelector(".invite-confirm")?.textContent).toContain("Lämna Crew?");
    await click(button("Stanna"));
    expect(container.querySelector(".invite-confirm")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tells an owner who got through to hand the server over first", async () => {
    reply(409, { error: "owner_must_transfer" });
    leave("en");
    await click(button("Leave server"));
    await click(button("Leave"));
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Hand it over");
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("Hand the server over", () => {
  const candidates = [
    { id: "u2", name: "Bob" },
    { id: "u3", name: "Carla" },
  ];
  const pick = async (userId: string) => {
    const select = container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      select.value = userId;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };

  it("needs a pick, asks, and posts the account of the pick once", async () => {
    reply(200, { success: true });
    show("en", <ServerTransferForm serverId="s1" serverName="Crew" candidates={candidates} />);
    expect(button("Hand over").disabled).toBe(true);
    await pick("u3");
    await click(button("Hand over"));
    expect(container.querySelector(".invite-confirm")?.textContent).toContain("Hand Crew over to Carla?");
    expect(fetchMock).not.toHaveBeenCalled();
    await click(button("Yes, hand it over"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/servers/s1/transfer");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ userId: "u3" });
    expect(router.refresh).toHaveBeenCalled();
  });

  it("reads a refusal in Swedish and leaves the page as it was", async () => {
    reply(403, { error: "Forbidden: Only the server owner can hand the server over" });
    show("sv", <ServerTransferForm serverId="s1" serverName="Crew" candidates={candidates} />);
    await pick("u2");
    await click(button("Lämna över"));
    await click(button("Ja, lämna över"));
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Förbjudet: bara serverns ägare kan lämna över servern");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("says there is no one to hand it to when the owner is alone", () => {
    show("en", <ServerTransferForm serverId="s1" serverName="Crew" candidates={[]} />);
    expect(container.querySelector("select")).toBeNull();
    expect(container.textContent).toContain("no one else");
  });
});
