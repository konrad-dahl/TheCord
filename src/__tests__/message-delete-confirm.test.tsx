// Deleting one's own message asks inline, under the message, the way the servers list asks about a server: no native
// confirm() box, "Keep" leaves the message alone, "Delete message" sends the request, and Escape closes the question.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import MessageList from "@/components/chat/MessageList";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import { fakeSealed } from "./fake-sealed";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bob = { id: "bob", name: "Bob" };
const names = new Map([[bob.id, bob.name]]);

const mine: ClientMessage = {
  id: "m1",
  clientId: "client-m1",
  content: "a message of mine",
  sentAt: new Date(Date.UTC(2026, 11, 14, 10, 0, 0)).toISOString(),
  sequence: 1,
  status: "SENT",
  serverId: "s1",
  channelId: "c1",
  member: { id: "member-bob", role: "GUEST", user: bob } as never,
  replyToId: null,
  replyTo: null,
  replyToDeleted: false,
  editedAt: null,
  reactions: [],
};

/** The person's device, which signs the deletion and sends it to the group. */
let device: ReturnType<typeof fakeSealed>["sealed"]["channels"];

function Harness() {
  const [messages, setMessages] = useState([mine]);
  const [more, setMore] = useState(false);
  return (
    <MessageList
      serverId="s1"
      channelId="c1"
      messages={messages}
      setMessages={setMessages}
      loaded
      hasMoreMessages={more}
      setHasMoreMessages={setMore}
      reconnecting={false}
      onRetry={async () => {}}
      lastReadMessageId={null}
      setLastReadMessageId={() => {}}
      currentMember={{ id: "member-bob", role: "GUEST" as never, user: bob }}
      names={names}
      onAtBottomChange={() => {}}
      canPost
      onReply={() => {}}
      replyingToId={null}
      onCancelReply={() => {}}
      sealed={device}
    />
  );
}

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let confirmMock: ReturnType<typeof vi.fn>;

async function render(lang: Lang) {
  await act(async () =>
    root.render(
      <I18nProvider lang={lang}>
        <DebugProvider>
          <Harness />
        </DebugProvider>
      </I18nProvider>,
    ),
  );
}

const click = (target: Element | null) => act(async () => void target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const item = () => container.querySelector<HTMLElement>('[data-message-id="m1"]')!;
const openDelete = async (label: string) => {
  await act(async () => void item().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  await act(async () => void item().dispatchEvent(new MouseEvent("mouseenter")));
  await click(container.querySelector(`button[aria-label="${label}"]`));
};

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  device = fakeSealed().sealed.channels;
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  vi.stubGlobal("fetch", fetchMock);
  confirmMock = vi.fn(() => true);
  vi.stubGlobal("confirm", confirmMock);
  HTMLElement.prototype.scrollTo = vi.fn() as never;
  if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: (value: string) => value });
  localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("deleting one's own message", () => {
  it("asks inline and sends nothing until Delete message is pressed", async () => {
    await render("en");
    await openDelete("Delete message");
    const ask = container.querySelector('[role="alert"].message-confirm');
    expect(ask?.textContent).toContain("Delete this message?");
    expect(confirmMock).not.toHaveBeenCalled();
    expect(device.remove).not.toHaveBeenCalled();

    const del = [...ask!.querySelectorAll("button")].find((b) => b.textContent === "Delete message");
    await click(del!);
    expect(device.remove).toHaveBeenCalledExactlyOnceWith("c1", "m1");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector('[data-message-id="m1"]')).toBeNull();
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it("keeps the message when Keep is pressed", async () => {
    await render("en");
    await openDelete("Delete message");
    const keep = [...container.querySelectorAll(".message-confirm button")].find((b) => b.textContent === "Keep");
    await click(keep!);
    expect(container.querySelector(".message-confirm")).toBeNull();
    expect(device.remove).not.toHaveBeenCalled();
    expect(item()).not.toBeNull();
  });

  it("closes the question on Escape", async () => {
    await render("en");
    await openDelete("Delete message");
    const ask = container.querySelector(".message-confirm")!;
    await act(async () => void ask.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(container.querySelector(".message-confirm")).toBeNull();
  });

  it("asks in Swedish", async () => {
    await render("sv");
    await openDelete("Radera meddelande");
    const ask = container.querySelector(".message-confirm")!;
    expect(ask.textContent).toContain("Radera det här meddelandet?");
    expect([...ask.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Behåll", "Radera meddelande"]);
  });
});

describe("the components", () => {
  it("call no native confirm()", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name)) files.push(path);
      }
    };
    walk(join(process.cwd(), "src/components"));
    const offenders = files.filter((f) => /(^|[^.\w])(window\.)?confirm\(/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
