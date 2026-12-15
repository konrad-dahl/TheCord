// The composer keeps what a person was typing under a scope that holds their user id, puts it back after a mount,
// shows another person's draft (or none) when another person signs in while the chat stays open, and drops it on send.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MessageInput from "@/components/chat/MessageInput";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { draftScope } from "@/lib/drafts";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("MessageInput drafts", () => {
  let container: HTMLDivElement;
  let root: Root;
  let send: ReturnType<typeof vi.fn<(content: string, attachments: unknown[]) => Promise<void>>>;

  const render = (scope: string) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <MessageInput
              userRole="GUEST"
              isRestricted={false}
              onSendMessage={send}
              attachmentsPath="/api/servers/s1/channels/c1/attachments"
              members={[]}
              draftScope={scope}
            />
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    send = vi.fn(async () => {});
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
  });

  const field = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
  const type = (text: string) =>
    act(async () => {
      const el = field();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
      el.setSelectionRange(text.length, text.length);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("keeps what is typed and puts it back after a mount", async () => {
    const scope = draftScope("u1", "c1", false);
    await render(scope);
    await type("half a thought");
    expect(JSON.parse(localStorage.getItem("drafts")!)).toEqual({ [scope]: "half a thought" });
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(scope);
    expect(field().value).toBe("half a thought");
  });

  it("shows another person's draft, or an empty box, when another person signs in on the same chat", async () => {
    const first = draftScope("u1", "c1", false);
    const second = draftScope("u2", "c1", false);
    await render(first);
    await type("the first person's text");
    await render(second);
    expect(field().value).toBe("");
    await type("the second person's text");
    await render(first);
    expect(field().value).toBe("the first person's text");
    await render(second);
    expect(field().value).toBe("the second person's text");
  });

  it("removes the draft when the message is sent", async () => {
    const scope = draftScope("u1", "c1", false);
    await render(scope);
    await type("send me");
    await act(async () => void field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(send).toHaveBeenCalledTimes(1);
    expect(field().value).toBe("");
    expect(localStorage.getItem("drafts")).toBeNull();
  });
});
