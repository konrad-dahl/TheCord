// The worker that shows the alert of a Web Push while TheCord is closed (public/push-sw.js), and the settings control that turns it on.
// The worker shows the two words the server sent and nothing it could add; the control asks for permission only on a click, saves
// the browser's subscription on the server, and is not drawn at all while the encryption switch is off.
import { createRequire } from "node:module";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NotificationSettings from "@/components/settings/NotificationSettings";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);
const { createPushWorker, noticeOf, destination, TAG } = require("../../public/push-sw.js") as {
  createPushWorker: (env: unknown) => { onPush: (event: unknown) => Promise<void>; onClick: (event: unknown) => Promise<unknown> };
  noticeOf: (data: { json: () => unknown } | null, language?: string) => { title: string; body: string };
  destination: (language?: string) => string;
  TAG: string;
};

const data = (value: unknown) => ({ json: () => value });

describe("the push worker", () => {
  it("shows exactly the title and the body the server sent, under one tag", async () => {
    const shown: unknown[][] = [];
    const worker = createPushWorker({ registration: { showNotification: async (...args: unknown[]) => void shown.push(args) }, clients: {}, language: "en-US" });
    await worker.onPush({ data: data({ title: "TheCord", body: "You have a new message", sender: "Anna", text: "secret", channel: "layoffs" }) });
    expect(shown).toEqual([["TheCord", { body: "You have a new message", tag: TAG, renotify: true }]]);
    expect(JSON.stringify(shown)).not.toMatch(/Anna|secret|layoffs/);
  });

  it("shows the plain words in the browser's language when the push has no usable data, because a push must always show something", () => {
    expect(noticeOf(null, "en-GB")).toEqual({ title: "TheCord", body: "You have a new message" });
    expect(noticeOf(null, "sv-SE")).toEqual({ title: "TheCord", body: "Du har ett nytt meddelande" });
    expect(noticeOf({ json: () => { throw new Error("not json"); } }, "en")).toEqual({ title: "TheCord", body: "You have a new message" });
    expect(noticeOf(data({ title: 1, body: {} }), "en")).toEqual({ title: "TheCord", body: "You have a new message" });
    expect(noticeOf(data({ title: "x".repeat(500), body: "y" }), "en").title).toHaveLength(80);
  });

  it("brings a window forward on a click, or opens the direct messages in the browser's language", async () => {
    const close = vi.fn();
    const focus = vi.fn(async () => "focused");
    const openWindow = vi.fn(async () => "opened");
    const withWindow = createPushWorker({ registration: {}, clients: { matchAll: async () => [{ focus }], openWindow }, language: "en" });
    expect(await withWindow.onClick({ notification: { close } })).toBe("focused");
    expect(close).toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    const none = createPushWorker({ registration: {}, clients: { matchAll: async () => [], openWindow }, language: "sv-SE" });
    await none.onClick({ notification: { close } });
    expect(openWindow).toHaveBeenCalledWith("/meddelanden");
    expect(destination("en")).toBe("/en/messages");
  });
});

class FakeSubscription {
  endpoint = "https://push.example.test/send/abc";
  unsubscribe = vi.fn(async () => true);
  toJSON() {
    return { endpoint: this.endpoint, keys: { p256dh: "P".repeat(87), auth: "A".repeat(22) } };
  }
}

describe("the settings control", () => {
  let host: HTMLDivElement;
  let root: Root;
  let calls: { url: string; method: string; body?: unknown }[];
  let subscription: FakeSubscription | null;
  let permission: NotificationPermission;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    calls = [];
    subscription = null;
    permission = "default";
    class FakeNotification {
      static get permission() {
        return permission;
      }
      static requestPermission = vi.fn(async () => permission);
    }
    vi.stubGlobal("Notification", FakeNotification);
    vi.stubGlobal("PushManager", class {});
    const registration = {
      pushManager: {
        getSubscription: async () => subscription,
        subscribe: vi.fn(async () => (subscription = new FakeSubscription())),
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register: vi.fn(async () => registration), getRegistration: vi.fn(async () => registration), ready: Promise.resolve(registration) },
    });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (!init?.method) return new Response(JSON.stringify({ publicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U" }), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  const mount = async (lang: Lang, closedPush: boolean) => {
    await act(async () => root.render(<I18nProvider lang={lang}><NotificationSettings servers={[]} closedPush={closedPush} /></I18nProvider>));
  };
  const button = (text: RegExp) => [...host.querySelectorAll("button")].find((b) => text.test(b.textContent ?? ""));

  it("is not drawn, and asks the browser for nothing, while the encryption switch is off", async () => {
    await mount("en", false);
    expect(host.textContent).not.toMatch(/While TheCord is closed/);
    expect(calls).toEqual([]);
  });

  it("asks on a click only, then keeps the subscription and the language on the server, and forgets it on the next click", async () => {
    await mount("sv", true);
    expect(host.textContent).toContain("När TheCord är stängt");
    expect(calls).toEqual([]);
    permission = "granted";
    await act(async () => button(/Slå på aviseringar när stängt/)!.click());
    expect(calls.map((c) => c.method + " " + c.url)).toEqual(["GET /api/e2ee/push", "PUT /api/e2ee/push"]);
    expect(calls[1].body).toEqual({ endpoint: "https://push.example.test/send/abc", keys: { p256dh: "P".repeat(87), auth: "A".repeat(22) }, language: "sv" });
    expect(host.textContent).toContain("Aviseringar när TheCord är stängt är på");

    await act(async () => button(/Stäng av aviseringar när stängt/)!.click());
    expect(calls[2]).toMatchObject({ method: "DELETE", url: "/api/e2ee/push", body: { endpoint: "https://push.example.test/send/abc" } });
    expect(button(/Slå på aviseringar när stängt/)).toBeTruthy();
  });

  it("says so when the person refuses the permission, and subscribes nothing", async () => {
    await mount("en", true);
    permission = "denied";
    await act(async () => button(/Turn on alerts while closed/)!.click());
    expect(host.textContent).toContain("did not allow notifications");
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it.each([["en", /Turn on alerts while closed/, "Your browser did not allow notifications"], ["sv", /Slå på aviseringar när stängt/, "Webbläsaren tillät inte aviseringar"]] as const)(
    "tells a person whose browser blocks notifications already, when the button is pressed, in %s",
    async (lang, label, words) => {
      permission = "denied";
      await mount(lang, true);
      await act(async () => button(label)!.click());
      expect(host.querySelector("[role='alert']")!.textContent).toContain(words);
      expect(subscription).toBeNull();
    },
  );
});
