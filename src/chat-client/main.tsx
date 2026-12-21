// The entry of the chat client: one bundle for every chat address, mounted into the fixed shell (public/chat-shell.html, written by
// scripts/build-chat-client.mjs). The screens, the router and the reads from /api/chat are in app.tsx.
import "@/styles/theme.scss";
import "./fonts.css";
import "./shell.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ChatClient } from "./app";
import { loadE2eeClient } from "./e2ee-loader";

const container = document.getElementById("root");
if (!container) throw new Error("The chat shell has no #root element");

createRoot(container).render(
  <StrictMode>
    <ChatClient openE2ee={loadE2eeClient} />
  </StrictMode>,
);
