import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { loadDraft, saveDraft } from "./draftStore";
import type { ClientMessage } from "./ChatContainer";
import { mentionsAsText } from "@/lib/mentions";
import { isStorageWords } from "@/lib/storage-words";

/**
 * A message the server had no room for stands in the list with a Retry button, and nowhere else: the device has dropped it. When the chat
 * is left (another channel, another page, a reload) its text goes into the draft of the box, before whatever is written there, so that it is
 * there when the person comes back.
 */
export function useKeepRefused(input: { scope: string; channelId: string; messages: ClientMessage[]; setMessages: Dispatch<SetStateAction<ClientMessage[]>>; names: ReadonlyMap<string, string>; gone: string }): void {
  const latest = useRef(input);
  useEffect(() => {
    latest.current = input;
  });
  useEffect(() => {
    /** Puts the refused texts in the draft and answers which messages they were of. */
    const keep = (): Set<string> => {
      const { scope, channelId, messages, names, gone } = latest.current;
      const refused = messages.filter((m) => m.channelId === channelId && m.status === "FAILED" && isStorageWords(m.error));
      const draft = loadDraft(scope);
      const texts = refused.map((m) => mentionsAsText(m.content, names, gone)).filter((text) => text && !draft.includes(text));
      if (texts.length > 0) saveDraft(scope, [...texts, draft].filter(Boolean).join("\n"));
      return new Set(refused.map((m) => m.clientId));
    };
    const onHide = () => void keep();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      const kept = keep();
      // The text is in the box from now on, so the list does not show it a second time
      if (kept.size > 0) latest.current.setMessages((prev) => prev.filter((m) => !kept.has(m.clientId)));
    };
  }, []);
}
