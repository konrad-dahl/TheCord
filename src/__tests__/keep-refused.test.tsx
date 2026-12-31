// The text of a message the server had no room for: the device has dropped it, so the page keeps it in the draft of the box when the chat is
// left, in front of what is written there, once, and only for that refusal (a message that failed for another reason may still go out).
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import { loadDraft, saveDraft } from "@/components/chat/draftStore";
import { useKeepRefused } from "@/components/chat/useKeepRefused";
import { getT } from "@/i18n/dictionary";
import { STORAGE_BUDGET_REACHED, STORAGE_FULL } from "@/lib/storage-words";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SCOPE = "u1:ch:c1";
const message = (clientId: string, content: string, over: Partial<ClientMessage> = {}): ClientMessage => ({ id: clientId, clientId, content, sentAt: "", sequence: 1, status: "FAILED", serverId: "s1", channelId: "c1", member: null, error: STORAGE_FULL, ...over }) as ClientMessage;

let left: ClientMessage[];
function Chat({ initial }: { initial: ClientMessage[] }) {
  const [messages, setMessages] = useState(initial);
  useKeepRefused({ scope: SCOPE, channelId: "c1", messages, setMessages, names: new Map([["u2", "Bob"]]), gone: "gone" });
  return null;
}
function Page({ open, initial }: { open: boolean; initial: ClientMessage[] }) {
  return open ? <Chat initial={initial} /> : null;
}

let root: Root;
beforeEach(() => {
  localStorage.clear();
  left = [message("a", "the first, to <@u2>"), message("b", "the second", { error: STORAGE_BUDGET_REACHED }), message("c", "no network", { error: "Failed to fetch" }), message("d", "elsewhere", { channelId: "c2" }), message("e", "sent", { status: "SENT" })];
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

describe("a message there was no room for", () => {
  it("is in the box when the person comes back to the chat, before what they had begun to write", () => {
    saveDraft(SCOPE, "and a third");
    act(() => root.render(<Page open initial={left} />));
    act(() => root.render(<Page open={false} initial={left} />));
    expect(loadDraft(SCOPE)).toBe("the first, to @Bob\nthe second\nand a third");
  });

  it("is kept when the page is reloaded, and once however often it is hidden", () => {
    act(() => root.render(<Page open initial={left} />));
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pagehide"));
    expect(loadDraft(SCOPE)).toBe("the first, to @Bob\nthe second");
  });

  it("changes no draft while nothing was refused", () => {
    act(() => root.render(<Page open initial={left.slice(2)} />));
    act(() => root.render(<Page open={false} initial={left} />));
    expect(loadDraft(SCOPE)).toBe("");
  });

  it("says why in both languages", () => {
    for (const words of [STORAGE_FULL, STORAGE_BUDGET_REACHED]) {
      expect(getT("en").err(words)).toBe(words);
      expect(getT("sv").err(words)).not.toBe(words);
    }
  });
});
