// The Copy invite link button sits in a server's row only when the row carries a code, which the page gives to owners
// and moderators.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServersList, { type ServerSummary } from "@/components/ServersList";
import { I18nProvider } from "@/i18n/I18nProvider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const row = (role: string, inviteCode?: string): ServerSummary => ({
  id: `s-${role}`,
  name: `Server ${role}`,
  ...(inviteCode && { inviteCode }),
  isRestricted: false,
  memberCount: 3,
  role,
  unread: false,
  mentions: 0,
  last: null,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function show(servers: ServerSummary[]) {
  act(() => {
    root.render(
      <I18nProvider lang="en">
        <ServersList initialServers={servers} firstName="Me" />
      </I18nProvider>,
    );
  });
}

const rowFor = (name: string) =>
  [...container.querySelectorAll("li.server-row")].find((li) => li.textContent?.includes(name)) as HTMLElement;
const hasCopyButton = (name: string) => [...rowFor(name).querySelectorAll("button")].some((b) => b.textContent === "Copy invite link");

describe("the server list", () => {
  it("shows the copy button on an owner's and a moderator's row and not on a guest's", () => {
    show([row("OWNER", "code-1"), row("MODERATOR", "code-2"), row("GUEST")]);
    expect(hasCopyButton("Server OWNER")).toBe(true);
    expect(hasCopyButton("Server MODERATOR")).toBe(true);
    expect(hasCopyButton("Server GUEST")).toBe(false);
  });
});
