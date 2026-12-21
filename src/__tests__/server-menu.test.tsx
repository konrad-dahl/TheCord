// The server's actions sit behind its name, and the member column of a wide screen can be hidden.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerMenu from "@/components/chat/ServerMenu";
import { Panel, PanelTrack, usePanels } from "@/components/chat/Panels";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function render(lang: Lang, node: React.ReactNode) {
  await act(async () => root.render(<I18nProvider lang={lang}>{node}</I18nProvider>));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const menu = (
  <ServerMenu>
    <div className="server-info-head">
      <h1>Design Review</h1>
    </div>
    <p>Where the team shares work</p>
    <a href="https://example.com/servers">All servers</a>
    <button type="button">Leave server</button>
  </ServerMenu>
);

describe("the server menu", () => {
  const toggle = () => container.querySelector<HTMLButtonElement>(".server-menu-toggle")!;
  const panel = () => container.querySelector<HTMLElement>(".server-menu-panel")!;

  it("shows the server's name and keeps what it offers behind a button, labelled in the page's language", async () => {
    await render("en", menu);
    expect(container.querySelector("h1")?.textContent).toBe("Design Review");
    expect(panel().hidden).toBe(true);
    expect(toggle().getAttribute("aria-label")).toBe("Server menu");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().getAttribute("aria-controls")).toBe(panel().id);

    await render("sv", menu);
    expect(toggle().getAttribute("aria-label")).toBe("Servermeny");
  });

  it("opens on the button, and Escape closes it and gives the focus back to the button", async () => {
    await render("en", menu);
    await act(async () => toggle().click());
    expect(panel().hidden).toBe(false);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(panel().textContent).toContain("Leave server");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(panel().hidden).toBe(true);
    expect(document.activeElement).toBe(toggle());
  });

  it("closes on a press outside it and when a link in it is followed, and not for a button in it", async () => {
    await render("en", menu);
    await act(async () => toggle().click());
    await act(async () => panel().querySelector<HTMLButtonElement>("button")!.click());
    expect(panel().hidden).toBe(false);

    await act(async () => panel().querySelector<HTMLAnchorElement>("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    expect(panel().hidden).toBe(true);

    await act(async () => toggle().click());
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(panel().hidden).toBe(true);
  });
});

describe("the member column of a wide screen", () => {
  function Button() {
    const { membersOpen, toggleMembers } = usePanels();
    return (
      <button type="button" id="toggle" aria-expanded={membersOpen} onClick={toggleMembers}>
        members
      </button>
    );
  }

  it("is open to begin with and hides and shows from the button, out of the keyboard's reach while hidden", async () => {
    await render(
      "en",
      <PanelTrack className="server-chat-page">
        <Panel name="chat">
          <Button />
        </Panel>
        <Panel name="members">
          <p>Alice</p>
        </Panel>
      </PanelTrack>,
    );
    const track = container.firstElementChild as HTMLElement;
    const body = () => container.querySelector<HTMLElement>("[data-panel='members'] .panel-body")!;
    expect(track.dataset.members).toBe("open");
    expect(body().hasAttribute("inert")).toBe(false);

    await act(async () => container.querySelector<HTMLButtonElement>("#toggle")!.click());
    expect(track.dataset.members).toBe("closed");
    expect(body().hasAttribute("inert")).toBe(true);
    expect(container.querySelector("#toggle")!.getAttribute("aria-expanded")).toBe("false");

    await act(async () => container.querySelector<HTMLButtonElement>("#toggle")!.click());
    expect(track.dataset.members).toBe("open");
    expect(body().hasAttribute("inert")).toBe(false);
  });
});
