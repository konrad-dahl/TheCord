// A server's row in the servers list: the read-only label once, the owner's actions in one row, and what the
// messages are said once for the whole list.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServersList, { type ServerSummary } from "@/components/ServersList";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";
import { bodyOf } from "./compiled-css";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const row = (role: string, over: Partial<ServerSummary> = {}): ServerSummary => ({
  id: `s-${role}`,
  name: `Server ${role}`,
  inviteCode: role === "GUEST" ? undefined : "code",
  isRestricted: true,
  memberCount: 3,
  role,
  encrypted: false,
  ...over,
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

const show = (lang: "en" | "sv", servers: ServerSummary[]) =>
  act(() => {
    root.render(
      <I18nProvider lang={lang}>
        <ServersList initialServers={servers} firstName="Me" />
      </I18nProvider>,
    );
  });
const rowFor = (name: string) => [...container.querySelectorAll("li.server-row")].find((li) => li.textContent?.includes(name)) as HTMLElement;
const times = (text: string, phrase: string) => text.split(phrase).length - 1;

describe("the read-only label", () => {
  it("appears once on an owner's row: on the switch, not also as a chip", () => {
    show("en", [row("OWNER")]);
    const li = rowFor("Server OWNER");
    expect(times(li.textContent!, "Guests can only read")).toBe(1);
    expect(li.querySelector(".chip")).toBeNull();
    expect(li.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  });

  it("is the chip on a moderator's and a guest's row, which have no switch", () => {
    show("sv", [row("MODERATOR"), row("GUEST")]);
    for (const name of ["Server MODERATOR", "Server GUEST"]) {
      const li = rowFor(name);
      expect(times(li.textContent!, "Gäster kan bara läsa")).toBe(1);
      expect(li.querySelector(".chip")).not.toBeNull();
      expect(li.querySelector('[role="switch"]')).toBeNull();
    }
  });

  it("is not shown for a server that is open to guests", () => {
    show("en", [row("OWNER", { isRestricted: false })]);
    expect(rowFor("Server OWNER").querySelector(".chip")).toBeNull();
  });
});

describe("an owner's row", () => {
  it("keeps the switch, the invite link and the way into the settings on one line, and deletes nothing from the list", () => {
    show("en", [row("OWNER")]);
    const li = rowFor("Server OWNER");
    const manage = li.querySelectorAll(".server-row-manage");
    expect(manage).toHaveLength(1);
    expect(manage[0].querySelector('[role="switch"]')).not.toBeNull();
    expect([...manage[0].querySelectorAll(".btn")].map((el) => el.textContent)).toEqual(["Copy invite link", "New link", "Settings"]);
    expect(manage[0].querySelector("a.server-row-settings")?.getAttribute("href")).toBe("/en/servers/s-OWNER/settings");
    expect(li.textContent).not.toContain("Delete");
  });
});

describe("the line about what the messages are", () => {
  it("stands once under the list while every server on it is encrypted", () => {
    show("sv", [row("OWNER", { encrypted: true }), row("GUEST", { encrypted: true })]);
    expect(document.body.textContent!.split(dictionary.sv.servers.encryptedMessages)).toHaveLength(2);
    expect(rowFor("Server OWNER").textContent).not.toContain(dictionary.sv.servers.encryptedMessages);
  });

  it("is not said where it is not true of all of them", () => {
    show("en", [row("OWNER", { encrypted: true }), row("GUEST")]);
    expect(document.body.textContent).not.toContain(dictionary.en.servers.encryptedMessages);
  });
});

describe("the role", () => {
  it("is said to the ones who run the server, and a guest is not told that they are one", () => {
    show("en", [row("OWNER"), row("MODERATOR"), row("GUEST")]);
    expect(rowFor("Server OWNER").querySelector(".role-label")?.textContent).toBe("Owner");
    expect(rowFor("Server MODERATOR").querySelector(".role-label")?.textContent).toBe("Moderator");
    expect(rowFor("Server GUEST").querySelector(".role-label")).toBeNull();
  });
});

describe("every role's row", () => {
  it("is the icon, the text and Open, in that order, with the owner's and the moderator's line after them", () => {
    show("en", [row("OWNER"), row("MODERATOR"), row("GUEST")]);
    for (const role of ["OWNER", "MODERATOR", "GUEST"]) {
      const parts = [...rowFor(`Server ${role}`).children];
      expect(parts[0].classList.contains("server-mark")).toBe(true);
      expect(parts[1].classList.contains("server-row-text")).toBe(true);
      expect(parts[2].classList.contains("server-row-open")).toBe(true);
      expect(parts[2].textContent).toBe("Open");
      expect(parts).toHaveLength(role === "GUEST" ? 3 : 4);
    }
    expect(bodyOf(".server-row", 1440)).toMatch(/grid-template-columns:\s*64px minmax\(0, 1fr\) auto/);
  });
});

describe("the row on a phone", () => {
  it("gives the switch a line of its own, as wide as the row, and leaves out Open, since the whole card opens the server", () => {
    expect(bodyOf(".server-row-manage")).toMatch(/grid-column:\s*1\s*\/\s*-1/);
    expect(bodyOf(".server-row-manage .switch-field")).toMatch(/flex:\s*1 1 100%/);
    expect(bodyOf(".server-row > .server-row-open")).toMatch(/display:\s*none/);
    expect(bodyOf(".server-row-link::after")).toMatch(/inset:\s*0/);
  });

  it("keeps the desktop row as it was: the text stays one column beside the icon", () => {
    expect(bodyOf(".server-row-text", 1440)).not.toMatch(/display:\s*contents/);
  });
});
