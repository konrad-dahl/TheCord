// The empty chat of an owner nobody has joined yet leads to the invite link, which the server's menu holds.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MessageList from "@/components/chat/MessageList";
import { Panel, PanelTrack } from "@/components/chat/Panels";
import ServerMenu from "@/components/chat/ServerMenu";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ann = { id: "ann", name: "Ann" };
const bob = { id: "bob", name: "Bob" };

let container: HTMLDivElement;
let root: Root;
let phone = false;
const scrollTo = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  phone = false;
  scrollTo.mockReset();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: phone && !query.includes("reduced-motion"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { value: scrollTo, configurable: true, writable: true });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function show(role: "OWNER" | "MODERATOR" | "GUEST", people: { id: string; name: string }[], lang: Lang = "en") {
  await act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <PanelTrack>
          <Panel name="drawer">
            <ServerMenu>
              <h1>Garden club</h1>
              <button type="button">Copy invite link</button>
            </ServerMenu>
          </Panel>
          <Panel name="chat">
            <MessageList
              serverId="s1"
              channelId="c1"
              messages={[]}
              setMessages={() => {}}
              loaded
              hasMoreMessages={false}
              setHasMoreMessages={() => {}}
              reconnecting={false}
              onRetry={async () => {}}
              lastReadMessageId={null}
              setLastReadMessageId={() => {}}
              currentMember={{ id: "member-ann", role: role as never, user: ann }}
              names={new Map(people.map((person) => [person.id, person.name]))}
              onAtBottomChange={() => {}}
              canPost
              onReply={() => {}}
              replyingToId={null}
              onCancelReply={() => {}}
            />
          </Panel>
        </PanelTrack>
      </I18nProvider>,
    ),
  );
}

const invite = (label = "Invite people") => [...container.querySelectorAll<HTMLButtonElement>(".chat-state button")].find((b) => b.textContent === label);
const menu = () => container.querySelector<HTMLElement>(".server-menu-panel")!;
const toggle = () => container.querySelector<HTMLButtonElement>(".server-menu-toggle")!;

describe("an owner who is alone in the server", () => {
  it("is offered to invite people, in the language of the page", async () => {
    await show("OWNER", [ann]);
    expect(container.querySelector(".chat-state")?.textContent).toContain("Only you are here so far.");
    expect(invite()).toBeDefined();

    await show("OWNER", [ann], "sv");
    expect(invite("Bjud in folk")).toBeDefined();
  });

  it("gets the server's menu with the link from the button, every time it is pressed, with the focus on its top", async () => {
    await show("OWNER", [ann]);
    expect(menu().hidden).toBe(true);
    for (let press = 0; press < 2; press++) {
      await act(async () => invite()!.click());
      expect(menu().hidden).toBe(false);
      expect(document.activeElement).toBe(toggle());
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(menu().hidden).toBe(true);
    }
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("has the drawer slide in on a phone, where the menu is", async () => {
    phone = true;
    await show("OWNER", [ann]);
    await act(async () => invite()!.click());
    expect(menu().hidden).toBe(false);
    expect(scrollTo).toHaveBeenCalledWith({ left: 0, behavior: "smooth" });
  });
});

describe("everybody else", () => {
  it.each([
    ["an owner with a member", "OWNER", [ann, bob]],
    ["a moderator", "MODERATOR", [ann, bob]],
    ["a guest", "GUEST", [ann, bob]],
  ] as const)("%s reads the ordinary empty chat", async (_, role, people) => {
    await show(role, [...people]);
    expect(invite()).toBeUndefined();
    expect(container.querySelector(".chat-state")?.textContent).toContain("Nothing to read here yet");
  });
});
