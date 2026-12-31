// The phone's rail of servers: the open one marked, nothing counted on any, and a way to the messages and to the
// list of servers, in both languages.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ServerRail, { type RailServer } from "@/components/chat/ServerRail";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// What an answer says of unread messages is drawn nowhere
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

  it("puts no count and no mark on a server or on the messages: only the person's device knows what is unread", async () => {
    await mount();
    expect(container.querySelector("[class*=badge], .is-unread, .unread-dot")).toBeNull();
    for (const id of ["s1", "s2", "s3"]) expect(tile(id).textContent).not.toMatch(/\d|unread/i);
  });

  it("leads to the messages and to the servers", async () => {
    await mount();
    const messages = container.querySelector<HTMLAnchorElement>(".rail-messages")!;
    expect(messages.getAttribute("href")).toBe("/en/messages");
    expect(messages.getAttribute("aria-label")).toBe("Messages");
    expect(container.querySelector<HTMLAnchorElement>(".rail-add")!.getAttribute("href")).toBe("/en/servers");
  });

  it("is in Swedish at the Swedish addresses", async () => {
    await mount("sv");
    expect(container.querySelector("nav")!.getAttribute("aria-label")).toBe("Servrar");
    expect(container.querySelector<HTMLAnchorElement>(".rail-messages")!.getAttribute("href")).toBe("/meddelanden");
    expect(container.querySelector<HTMLAnchorElement>(".rail-add")!.getAttribute("aria-label")).toBe("Alla servrar: skapa en eller gå med via en inbjudan");
  });
});
