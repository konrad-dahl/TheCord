// The phone's rail of servers: the open one marked, the others with a dot and a count of mentions, and a way to the
// messages and to the list of servers, in both languages.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerRail, { type RailServer } from "@/components/chat/ServerRail";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const direct = vi.hoisted(() => ({ enabled: true, unreadTotal: 0 }));
vi.mock("@/components/direct/DirectProvider", () => ({ useDirect: () => direct }));

const servers: RailServer[] = [
  { id: "s1", name: "Design Review", unread: true, mentions: 2 },
  { id: "s2", name: "weekend hikers", unread: true, mentions: 0 },
  { id: "s3", name: "Backend Guild", unread: false, mentions: 0 },
];

describe("ServerRail", () => {
  let container: HTMLDivElement;
  let root: Root;

  const mount = (lang: Lang = "en", activeId = "s1") =>
    act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <ServerRail servers={servers} activeId={activeId} />
        </I18nProvider>,
      ),
    );
  const tile = (id: string) => container.querySelector<HTMLAnchorElement>(`a[href$="/servers/${id}"]`)!;

  beforeEach(() => {
    direct.enabled = true;
    direct.unreadTotal = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("has a tile for every server with its first letter, the one that is open marked", async () => {
    await mount();
    expect([...container.querySelectorAll(".rail-server")].map((a) => a.querySelector("[aria-hidden]")!.textContent)).toEqual(["D", "W", "B"]);
    expect(tile("s1").getAttribute("aria-current")).toBe("page");
    expect(tile("s2").hasAttribute("aria-current")).toBe(false);
    expect(tile("s1").closest("li")!.classList.contains("is-active")).toBe(true);
  });

  it("marks a server with something unread, and counts its mentions, but not the one that is open", async () => {
    await mount();
    expect(tile("s1").closest("li")!.classList.contains("is-unread")).toBe(false);
    expect(tile("s1").querySelector(".rail-badge")).toBeNull();

    expect(tile("s2").closest("li")!.classList.contains("is-unread")).toBe(true);
    expect(tile("s2").querySelector(".rail-badge")).toBeNull();
    expect(tile("s3").closest("li")!.classList.contains("is-unread")).toBe(false);

    await mount("en", "s3");
    expect(tile("s1").querySelector(".rail-badge")!.textContent).toBe("2");
    expect(tile("s1").textContent).toContain("Design Review. Unread messages in this server. 2 mentions in this server");
  });

  it("leads to the messages, with the count of unread ones, and to the servers", async () => {
    await mount();
    const messages = container.querySelector<HTMLAnchorElement>(".rail-messages")!;
    expect(messages.getAttribute("href")).toBe("/en/messages");
    expect(messages.getAttribute("aria-label")).toBe("Messages");
    expect(messages.querySelector(".rail-badge")).toBeNull();

    direct.unreadTotal = 3;
    await mount();
    expect(messages.getAttribute("aria-label")).toBe("Messages, 3 unread");
    expect(messages.querySelector(".rail-badge")!.textContent).toBe("3");

    direct.unreadTotal = 140;
    await mount();
    expect(messages.querySelector(".rail-badge")!.textContent).toBe("99+");

    expect(container.querySelector<HTMLAnchorElement>(".rail-add")!.getAttribute("href")).toBe("/en/servers");
  });

  it("shows no count of messages while the person's stream is not open", async () => {
    direct.enabled = false;
    direct.unreadTotal = 5;
    await mount();
    expect(container.querySelector(".rail-messages .rail-badge")).toBeNull();
  });

  it("is in Swedish at the Swedish addresses", async () => {
    await mount("sv");
    expect(container.querySelector("nav")!.getAttribute("aria-label")).toBe("Servrar");
    expect(container.querySelector<HTMLAnchorElement>(".rail-messages")!.getAttribute("href")).toBe("/meddelanden");
    expect(container.querySelector<HTMLAnchorElement>(".rail-add")!.getAttribute("aria-label")).toBe("Alla servrar: skapa en eller gå med via en inbjudan");
  });
});
