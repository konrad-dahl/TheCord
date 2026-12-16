"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * Set by the page frame when the page is the chat client's, on the chat origin (docs/decisions/chat-origin.md): there is no
 * Clerk there, so what would open Clerk's sign-in or its menu is a link to the main origin instead. Null on the main origin.
 */
const ChatOriginContext = createContext<{ main: string } | null>(null);

export function ChatOriginProvider({ main, children }: { main: string; children: ReactNode }) {
  return <ChatOriginContext.Provider value={{ main }}>{children}</ChatOriginContext.Provider>;
}

export function useChatOrigin(): { main: string } | null {
  return useContext(ChatOriginContext);
}
