// The New link button of an owner or a moderator: it asks first, calls the route once confirmed, and then shows the new
// link (and the copy button holds it). A refusal reads in the language of the page.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InviteControls from "@/components/InviteControls";
import { I18nProvider } from "@/i18n/I18nProvider";
import { bodyOf } from "./compiled-css";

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
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (lang: "en" | "sv", onChange?: (code: string) => void) =>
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

  it("posts to the route once confirmed, then shows the new link in the language of the page and hands the code on", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ inviteCode: "newcode" }) });
    const onChange = vi.fn();
    show("sv", onChange);
    await click(button("Ny länk"));
    await click(button("Byt länk"));
    expect(fetchMock).toHaveBeenCalledWith("/api/servers/srv-1/invite/regenerate", expect.objectContaining({ method: "POST" }));
    expect(onChange).toHaveBeenCalledWith("newcode");
    const done = container.querySelector(".invite-done");
    expect(done?.textContent).toContain("Ny länk klar");
    expect(done?.querySelector("code")?.textContent).toBe(`${window.location.origin}/invite/newcode`);
    expect(container.querySelector(".invite-confirm")).toBeNull();
  });

  it("builds the English link under /en", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ inviteCode: "newcode" }) });
    show("en");
    await click(button("New link"));
    await click(button("Replace link"));
    expect(container.querySelector(".invite-done code")?.textContent).toBe(`${window.location.origin}/en/invite/newcode`);
  });

  it("shows a refusal as an error and no link", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "Forbidden: Only owners and moderators can replace the invite link" }) });
    show("sv");
    await click(button("Ny länk"));
    await click(button("Byt länk"));
    expect(container.querySelector(".invite-done")).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Förbjudet: bara ägare och moderatorer kan byta inbjudningslänken");
  });
});
