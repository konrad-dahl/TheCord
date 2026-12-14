// The composer's autocomplete: typing @ opens the server's members, the arrows move, Enter or Tab pick, Escape closes,
// the box shows @Name and the message goes out with the member's token.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MessageInput from "@/components/chat/MessageInput";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const members = [
  { id: "u-alice", name: "Alice" },
  { id: "u-albin", name: "Albin" },
  { id: "u-bob", name: "Bob" },
];

describe("MessageInput mentions", () => {
  let container: HTMLDivElement;
  let root: Root;
  let send: ReturnType<typeof vi.fn<(content: string, attachments: unknown[]) => Promise<void>>>;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    send = vi.fn(async () => {});
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <MessageInput userRole="GUEST" isRestricted={false} onSendMessage={send} attachmentsPath="/api/servers/s1/channels/c1/attachments" members={members} />
          </DebugProvider>
        </I18nProvider>,
      ),
    );
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const field = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
  const options = () => [...container.querySelectorAll<HTMLElement>("[role=option]")];
  const active = () => options().findIndex((o) => o.getAttribute("aria-selected") === "true");
  const names = () => options().map((o) => o.textContent);

  /** Type into the box the way a browser does: the value changes, the caret sits behind it, an input event fires. */
  const type = (text: string) =>
    act(async () => {
      const el = field();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
      el.setSelectionRange(text.length, text.length);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const key = (name: string, init: KeyboardEventInit = {}) =>
    act(async () => void field().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init })));

  it("opens on @ with every member, and narrows as the name is typed", async () => {
    await type("hi @");
    expect(names()).toEqual(["AAlice", "AAlbin", "BBob"]);
    await type("hi @al");
    expect(names()).toEqual(["AAlice", "AAlbin"]);
    await type("hi @alb");
    expect(names()).toEqual(["AAlbin"]);
    await type("hi @zz");
    expect(options()).toHaveLength(0);
    expect(field().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens for nothing else: no @, an email address, a word that is finished", async () => {
    await type("hello");
    expect(options()).toHaveLength(0);
    await type("write to me@example.test");
    expect(options()).toHaveLength(0);
  });

  it("moves with the arrow keys and wraps around", async () => {
    await type("@");
    expect(active()).toBe(0);
    await key("ArrowDown");
    expect(active()).toBe(1);
    await key("ArrowDown");
    await key("ArrowDown");
    expect(active()).toBe(0);
    await key("ArrowUp");
    expect(active()).toBe(2);
    expect(field().getAttribute("aria-activedescendant")).toBe(options()[2].id);
  });

  it("picks the highlighted member with Enter, shows @Name and sends the token", async () => {
    await type("hi @al");
    await key("ArrowDown");
    await key("Enter");

    expect(field().value).toBe("hi @Albin ");
    expect(options()).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();

    await type("hi @Albin look");
    await key("Enter");
    expect(send).toHaveBeenCalledWith("hi <@u-albin> look", []);
  });

  it("picks with Tab too, and puts the caret behind the name", async () => {
    await type("@b");
    await key("Tab");
    expect(field().value).toBe("@Bob ");
    expect(field().selectionStart).toBe(5);
    expect(send).not.toHaveBeenCalled();
  });

  it("closes with Escape and then Enter sends the text as typed", async () => {
    await type("hello @al");
    expect(options()).toHaveLength(2);
    await key("Escape");
    expect(options()).toHaveLength(0);

    await key("Enter");
    expect(send).toHaveBeenCalledWith("hello @al", []);
  });

  it("sends a typed name that was never picked as plain text", async () => {
    await type("@Alice are you there");
    await key("Escape");
    await key("Enter");
    expect(send).toHaveBeenCalledWith("@Alice are you there", []);
  });

  it("picks with the mouse without losing the focus", async () => {
    await type("@bo");
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => void options()[0].dispatchEvent(down));
    expect(down.defaultPrevented).toBe(true);
    expect(field().value).toBe("@Bob ");
  });

  it("sends without a list open exactly as before: Enter sends, Shift+Enter does not", async () => {
    await type("plain message");
    await key("Enter", { shiftKey: true });
    expect(send).not.toHaveBeenCalled();
    await key("Enter");
    expect(send).toHaveBeenCalledWith("plain message", []);
    expect(field().value).toBe("");
  });
});
