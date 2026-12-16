// A conversation that still holds plaintext messages while end-to-end encryption is on says so in the list, in both languages;
// a conversation without them, and every conversation while the switch is off, says nothing.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConversationList from "@/components/direct/ConversationList";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { ConversationSummary } from "@/lib/direct";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/meddelanden" }));

const row = (id: string, name: string, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  other: { id: `u-${name.toLowerCase()}`, name },
  last: { excerpt: "hi", sentAt: "2026-12-15T10:00:00.000Z", authorId: `u-${name.toLowerCase()}` },
  unread: 0,
  ...extra,
});

describe("the label on a legacy conversation", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const show = (lang: Lang, conversations: ConversationSummary[]) =>
    act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <BlocksProvider>
            <ConversationList conversations={conversations} activeId={null} viewer={{ id: "u-me", name: "Me" }} now={new Date("2026-12-15T10:05:00.000Z")} />
          </BlocksProvider>
        </I18nProvider>,
      ),
    );
  const labels = () => [...container.querySelectorAll(".direct-row-legacy")].map((e) => e.textContent);

  it("is shown on the conversations marked legacy and on no other", async () => {
    await show("en", [row("c1", "Bob", { legacy: true, e2eeGroupId: null }), row("c2", "Carla", { legacy: false, e2eeGroupId: "g" }), row("c3", "Dan")]);
    expect(labels()).toEqual(["Not end-to-end encrypted"]);
    expect(container.querySelectorAll("[data-conversation-link]")).toHaveLength(3);
  });

  it("is in Swedish for the Swedish pages", async () => {
    await show("sv", [row("c1", "Bob", { legacy: true })]);
    expect(labels()).toEqual(["Inte end-to-end-krypterad"]);
  });
});
