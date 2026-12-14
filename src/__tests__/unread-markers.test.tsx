// What the markers look like: the dot and the mustard count on channels and servers, their words for a screen reader
// in both languages, the tab title on the server list, and a mention inside a message.
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChannelList from "@/components/chat/ChannelList";
import MessageText from "@/components/chat/MessageText";
import ServersList, { type ServerSummary } from "@/components/ServersList";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { RealtimeChannel } from "@/lib/realtime/bus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const channel = (id: string, name: string, position: number): RealtimeChannel => ({
  id,
  name,
  position,
  serverId: "s1",
  createdAt: "2026-12-14T09:00:00.000Z",
});
const channels = [channel("c1", "general", 0), channel("c2", "critique", 1), channel("c3", "assets", 2)];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  document.title = "TheCord";
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the channel column", () => {
  const show = (lang: Lang, unread: Record<string, { unread: boolean; mentions: number }>) =>
    act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <DebugProvider>
            <ChannelList serverId="s1" channels={channels} activeId="c1" isOwner={false} onChange={vi.fn()} unread={unread} />
          </DebugProvider>
        </I18nProvider>,
      ),
    );
  const item = (name: string) => [...container.querySelectorAll("li.channel-item")].find((li) => li.textContent?.includes(name))!;

  it("shows a dot on a channel with unread messages and a mustard count for its mentions, and nothing on a read one", async () => {
    await show("en", { c1: { unread: false, mentions: 0 }, c2: { unread: true, mentions: 0 }, c3: { unread: true, mentions: 4 } });

    expect(item("general").querySelector(".unread-dot, .mention-badge")).toBeNull();
    expect(item("general").className).not.toContain("is-unread");

    expect(item("critique").className).toContain("is-unread");
    expect(item("critique").querySelector(".unread-dot")).not.toBeNull();
    expect(item("critique").querySelector(".mention-badge")).toBeNull();

    expect(item("assets").querySelector(".unread-dot")).not.toBeNull();
    expect(item("assets").querySelector(".mention-badge")?.textContent).toBe("4");
  });

  it("says it in words too, in English and in Swedish", async () => {
    await show("en", { c3: { unread: true, mentions: 1 } });
    expect(item("assets").querySelector(".sr-only")?.textContent).toBe("Unread messages, 1 mention");
    await show("sv", { c3: { unread: true, mentions: 4 } });
    expect(item("assets").querySelector(".sr-only")?.textContent).toBe("Olästa meddelanden, 4 omnämnanden");
  });

  it("shows no marker for a channel the picture does not know", async () => {
    await show("en", {});
    expect(container.querySelector(".unread-dot, .mention-badge")).toBeNull();
  });
});

describe("the server list", () => {
  const row = (id: string, overrides: Partial<ServerSummary> = {}): ServerSummary => ({
    id,
    name: `Server ${id}`,
    isRestricted: false,
    memberCount: 3,
    role: "GUEST",
    unread: false,
    mentions: 0,
    last: null,
    ...overrides,
  });
  const show = (servers: ServerSummary[], lang: Lang = "en") =>
    act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <ServersList initialServers={servers} firstName="Me" />
        </I18nProvider>,
      ),
    );
  const rowOf = (id: string) => [...container.querySelectorAll("li.server-row")].find((li) => li.textContent?.includes(`Server ${id}`))!;

  it("shows a dot per server with unread messages and the server's mention total", async () => {
    await show([row("a"), row("b", { unread: true }), row("c", { unread: true, mentions: 3 })]);
    expect(rowOf("a").querySelector(".unread-dot, .mention-badge")).toBeNull();
    expect(rowOf("b").querySelector(".unread-dot")).not.toBeNull();
    expect(rowOf("b").querySelector(".mention-badge")).toBeNull();
    expect(rowOf("c").querySelector(".unread-dot")).not.toBeNull();
    expect(rowOf("c").querySelector(".mention-badge")?.textContent).toBe("3");
    expect(rowOf("c").querySelector(".sr-only")?.textContent).toBe("3 mentions in this server");
  });

  it("puts the mentions of all servers in the tab's title", async () => {
    await show([row("a", { unread: true, mentions: 2 }), row("b", { unread: true, mentions: 1 })]);
    expect(document.title).toBe("(3) TheCord");
  });

  it("leaves the title alone without mentions", async () => {
    await show([row("a", { unread: true })]);
    expect(document.title).toBe("TheCord");
  });
});

describe("a mention in a message", () => {
  const names = new Map([
    ["u-alice", "Alice"],
    ["u-alice2", "Alice"],
  ]);
  const html = (content: string) =>
    renderToStaticMarkup(<MessageText content={content} names={names} deletedLabel="Deleted user" viewerId="u-alice" />);

  it("reads @Name from the member list and marks the viewer's own", () => {
    const out = html("hej <@u-alice> och <@u-alice2>");
    expect(out).toContain('data-mention="u-alice"');
    expect(out).toContain('class="mention mention-self"');
    expect(out).toContain('class="mention" data-mention="u-alice2"');
    expect(out.match(/@Alice/g)).toHaveLength(2);
    expect(out).not.toContain("&lt;@");
  });

  it("reads a removed member as @Deleted user", () => {
    const out = html("bye <@u-gone>");
    expect(out).toContain("mention-removed");
    expect(out).toContain("@Deleted user");
    expect(out).not.toContain("u-gone>");
  });

  it("shows markup in the text as text", () => {
    const out = html("<script>alert(1)</script> <@u-alice>");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });
});
