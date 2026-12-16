import { headers } from "next/headers";
import { CHAT_HEADER, chatSplit, type ChatSplit } from "./chat-origin";

/** The split, when the page being rendered was asked for on the chat origin (the proxy marks the request); otherwise null. */
export async function chatRequest(): Promise<ChatSplit | null> {
  const split = chatSplit();
  if (!split) return null;
  return (await headers()).get(CHAT_HEADER) === "1" ? split : null;
}
