// What a conversation looks like, as far as the markup decides it: the author's own colour on the row and on the picture's place, the quote
// inside the bubble, a message of emoji alone without one, the day named where it begins, and who can read it said where it all begins.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChatContainer, { type ClientMessage } from "@/components/chat/ChatContainer";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";
import { tintOf } from "@/lib/tint";
import { fakeSealed, held } from "./fake-sealed";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const anna = { id: "u-anna", name: "Anna", avatarId: null };
const bo = { id: "u-bo", name: "Bo", avatarId: "pic-1" };
const by = (user: typeof anna | typeof bo) => ({ member: { id: `m-${user.id}`, role: "GUEST" as const, user } });
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const messages: ClientMessage[] = [
  held("a", "c1", "The key was in the jar", 1, { ...by(anna), sentAt: at(29, 23, 58) }),
  held("b", "c1", "And it still is", 2, { ...by(anna), sentAt: at(30, 0, 1) }),
  held("c", "c1", "\u{1F389}", 3, { ...by(bo), sentAt: at(30, 9) }),
  held("d", "c1", "Of course", 4, { ...by(anna), sentAt: at(30, 9, 1), replyToId: "a", replyTo: { id: "a", author: anna, excerpt: "The key was in the jar" } }),
  held("e", "c1", "\u{1F600}", 5, { ...by(anna), sentAt: at(30, 9, 2), replyToId: "a", replyTo: { id: "a", author: anna, excerpt: "The key was in the jar" } }),
  held("f", "c1", "Written by somebody who left", 6, { sentAt: at(30, 9, 3) }),
];

let container: HTMLDivElement;
let root: Root;
const row = (id: string) => container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 30, 12) });
  Element.prototype.scrollTo = () => {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <I18nProvider lang="en">
        <ChatContainer
          serverId="s1"
          channelId="c1"
          currentMember={{ id: "m-me", role: "GUEST", user: { id: "u-me", name: "Me", avatarId: null } }}
          isRestricted={false}
          messages={messages}
          setMessages={() => {}}
          loaded
          hasMoreMessages={false}
          setHasMoreMessages={() => {}}
          reconnecting={false}
          members={[anna, bo]}
          typingNames={[]}
          onAtBottomChange={() => {}}
          sealed={fakeSealed({}).sealed.channels}
        />
      </I18nProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("a conversation", () => {
  it("has its author's colour on the row and in the place of the picture, and a picture wins over the colour", () => {
    expect(row("a").classList.contains(tintOf(anna.id))).toBe(true);
    expect(row("a").querySelector(".message-avatar")!.classList.contains(tintOf(anna.id))).toBe(true);
    const picture = row("c").querySelector(".message-avatar")!;
    expect(picture.querySelector("img")).not.toBeNull();
    expect(picture.className).not.toMatch(/tint/);
    // The name and the bubble keep the colour of whoever has a picture
    expect(row("c").classList.contains(tintOf(bo.id))).toBe(true);
    // Nobody to take a colour from
    expect(row("f").className).not.toMatch(/tint-/);
  });

  it("puts the quote and the text in one bubble, and one emoji alone in none, unless it answers something", () => {
    expect(row("d").querySelector(".message-bubble > .message-quote")).not.toBeNull();
    expect(row("d").querySelector(".message-bubble > .message-text")?.textContent).toBe("Of course");
    expect(row("c").querySelector(".message-bubble")!.classList.contains("is-emoji")).toBe(true);
    expect(row("e").querySelector(".message-bubble")!.classList.contains("is-emoji")).toBe(false);
  });

  it("names each day once, and a new day starts with a name and a picture even in the middle of what one person writes", () => {
    expect([...container.querySelectorAll(".message-day")].map((day) => day.textContent)).toEqual(["Yesterday", "Today"]);
    expect(row("b").classList.contains("is-grouped")).toBe(false);
  });

  it("says who can read it where it begins, and explains no keys anywhere", () => {
    expect(container.querySelector(".message-list-start")?.textContent).toBe(dictionary.en.sealedChannels.note);
    expect(container.textContent).not.toMatch(/Shift|Enter sends|Esc /);
  });
});
