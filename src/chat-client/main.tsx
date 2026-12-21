// The entry of the chat client: one bundle for every chat address, mounted into the fixed shell (public/chat-shell.html, written by
// scripts/build-chat-client.mjs). For now it mounts a bare frame; the screens and their reads from /api come with the next cards.
import "@/styles/theme.scss";
import "./fonts.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { loadE2eeClient } from "./e2ee-loader";
import { setPageLoader } from "./shims/location";

export function ChatClient({ openE2ee }: { openE2ee: typeof loadE2eeClient }) {
  void openE2ee;
  return <div className="layout-main" data-chat-client="" />;
}

const container = document.getElementById("root");
if (!container) throw new Error("The chat shell has no #root element");

// No screen reads its data yet, so a refresh has nothing to refetch.
setPageLoader(() => {});
createRoot(container).render(
  <StrictMode>
    <ChatClient openE2ee={loadE2eeClient} />
  </StrictMode>,
);
