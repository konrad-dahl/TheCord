// The notification settings, and the old browser-only mute list on its way to the account: the section sets what each server
// counts, saved on the account, and says nothing of the browser's permission, since the only alerts are the ones of ClosedBrowserPush
// (push-sw.test.tsx). Both languages.
import { act, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MutedServersMove from "@/components/notifications/MutedServersMove";
import NotificationSettings from "@/components/settings/NotificationSettings";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let renders = 0;
const fresh = (node: ReactNode) => <Fragment key={++renders}>{node}</Fragment>;
const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(() => answer({})));
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const servers = [
  { id: "srv-1", name: "Design crew", level: null },
  { id: "srv-2", name: "Book club", level: "MENTIONS" as const },
];
const show = (lang: Lang) =>
  act(async () =>
    root.render(
      fresh(
        <I18nProvider lang={lang}>
          <NotificationSettings servers={servers} />
        </I18nProvider>,
      ),
    ),
  );

describe("the old browser-only mute list", () => {
  const load = () => act(async () => root.render(fresh(<MutedServersMove />)));
  const sent = () => vi.mocked(fetch).mock.calls;

  it("is sent to the account once and then removed from the browser", async () => {
    localStorage.setItem("muted-servers", JSON.stringify(["srv-1", "srv-2"]));
    await load();
    expect(sent().map(([path]) => path)).toEqual(["/api/me/notification-import"]);
    expect(JSON.parse(sent()[0][1]!.body as string)).toEqual({ mutedServers: ["srv-1", "srv-2"] });
    expect(localStorage.getItem("muted-servers")).toBeNull();
    await load();
    expect(sent()).toHaveLength(1);
  });

  it("stays in the browser when the account could not take it, to be sent again on the next page", async () => {
    localStorage.setItem("muted-servers", JSON.stringify(["srv-1"]));
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(new Response("{}", { status: 500 })));
    await load();
    expect(sent()).toHaveLength(1);
    expect(localStorage.getItem("muted-servers")).toBe(JSON.stringify(["srv-1"]));
    await load();
    expect(sent()).toHaveLength(2);
  });

  it("is only cleared, with nothing sent, when it holds no server", async () => {
    localStorage.setItem("muted-servers", "[]");
    await load();
    expect(sent()).toEqual([]);
    expect(localStorage.getItem("muted-servers")).toBeNull();
  });

  it("asks nothing of the account when the browser holds no list", async () => {
    await load();
    expect(sent()).toEqual([]);
  });
});

describe("the notification settings", () => {
  const rows = () => [...container.querySelectorAll(".notification-servers li")];
  const choice = (server: string, text: string) =>
    [...container.querySelectorAll<HTMLButtonElement>(`[role='radiogroup'][aria-label*='${server}'] [role='radio']`)].find((b) =>
      b.textContent!.startsWith(text),
    )!;
  const on = (server: string) =>
    [...container.querySelectorAll(`[role='radiogroup'][aria-label*='${server}'] [role='radio'][aria-checked='true']`)].map((b) => b.querySelector(".notify-choice-label")!.textContent);
  const saved = (server: string) => vi.mocked(fetch).mock.calls.filter(([path, init]) => path === `/api/servers/${server}/notifications` && init?.method === "PUT");
  /** The server answers a PUT with the settings it now holds. */
  const serverAnswers = (settings: { server: string | null; channels: Record<string, string> }) =>
    vi.mocked(fetch).mockImplementation((path, init) => (init?.method === "PUT" ? answer({ settings }) : answer({})));

  it("lists the person's servers, each with the three choices and the one that is set, in English", async () => {
    await show("en");
    expect(container.querySelector("h2")!.textContent).toBe("Notifications");
    expect(rows().map((r) => r.querySelector(".notification-server-name")!.textContent)).toEqual(["Design crew", "Book club"]);
    expect(on("Design crew")).toEqual(["All messages"]); // nothing chosen reads as all messages
    expect(on("Book club")).toEqual(["Mentions only"]);
    expect(container.querySelector("[role='radiogroup']")!.getAttribute("aria-label")).toBe("Notifications for Design crew");
    expect([...rows()[0].querySelectorAll("[role='radio']")].map((b) => b.querySelector(".notify-choice-label")!.textContent)).toEqual([
      "All messages",
      "Mentions only",
      "Muted",
    ]);
  });

  it("is in Swedish on the Swedish page", async () => {
    await show("sv");
    expect(container.querySelector("h2")!.textContent).toBe("Aviseringar");
    expect(container.querySelector("[role='radiogroup']")!.getAttribute("aria-label")).toBe("Aviseringar för Design crew");
    expect(on("Book club")).toEqual(["Bara omnämnanden"]);
    expect([...rows()[0].querySelectorAll("[role='radio']")].map((b) => b.querySelector(".notify-choice-label")!.textContent)).toEqual([
      "Alla meddelanden",
      "Bara omnämnanden",
      "Tystad",
    ]);
  });

  it("saves a choice on the account, for the server and no channel, and shows what the server answers", async () => {
    serverAnswers({ server: "MUTED", channels: {} });
    await show("en");
    await act(async () => choice("Design crew", "Muted").click());

    const [[, init]] = saved("srv-1");
    expect(JSON.parse(init!.body as string)).toEqual({ channelId: null, level: "MUTED" });
    expect(on("Design crew")).toEqual(["Muted"]);
    expect(on("Book club")).toEqual(["Mentions only"]);
    // Nothing of it is kept in the browser: the account is the one place
    expect(localStorage.getItem("muted-servers")).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it("leaves the choice where it was and says so when the account refuses it", async () => {
    vi.mocked(fetch).mockImplementation((path, init) =>
      init?.method === "PUT" ? Promise.resolve(new Response(JSON.stringify({ error: "x" }), { status: 500 })) : answer({}),
    );
    await show("en");
    await act(async () => choice("Design crew", "Muted").click());
    expect(on("Design crew")).toEqual(["All messages"]);
    expect(container.querySelector("[role='alert']")!.textContent).toBe("Could not save the setting. Try again.");
  });

  it("holds a server name of a hundred characters with no space in it", async () => {
    const long = "A".repeat(100);
    await act(async () =>
      root.render(
        fresh(
          <I18nProvider lang="en">
            <NotificationSettings servers={[{ id: "srv-9", name: long }]} />
          </I18nProvider>,
        ),
      ),
    );
    expect(rows()[0].querySelector(".notification-server-name")!.textContent).toBe(long);
    expect(choice(long, "Muted")).toBeDefined();
  });

  it("says so when the person is in no server", async () => {
    await act(async () => root.render(fresh(<I18nProvider lang="en"><NotificationSettings servers={[]} /></I18nProvider>)));
    expect(container.textContent).toContain("You are not in any server yet.");
    expect(container.querySelector(".notification-servers")).toBeNull();
  });

  it.each(["default", "granted", "denied"] as const)("offers no switch for alerts nothing sends, whatever the browser's permission is (%s), and never asks for it", async (permission) => {
    const requestPermission = vi.fn(async () => permission);
    vi.stubGlobal("Notification", { permission, requestPermission });
    await show("en");
    expect(container.querySelector("[role='status']")).toBeNull();
    expect([...container.querySelectorAll("button")].filter((b) => b.getAttribute("role") !== "radio")).toEqual([]);
    expect(requestPermission).not.toHaveBeenCalled();
  });
});
