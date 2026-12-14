// What the open workspace does when the stream tells it a moderator acted on the signed-in member: a time-out turns the
// composer into the note with its reason and ends by itself at the stated moment (one timer, not a check that repeats),
// a lift brings the composer back at once, and a ban or a removal makes the page ask again so the member reads why.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { WireEvent } from "@/lib/realtime/bus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static CLOSED = 2;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Array<(message: { data: string }) => void>>();
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (message: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  emit(event: WireEvent) {
    for (const listener of this.listeners.get(event.type) ?? []) listener({ data: JSON.stringify(event) });
  }
  static get latest() {
    return FakeEventSource.instances[FakeEventSource.instances.length - 1];
  }
}

const me = { id: "member-me", role: "GUEST" as const, user: { id: "u-me", name: "Me" } };
const people = [me.user, { id: "u-anna", name: "Anna" }];
const channel = { id: "c1", name: "general", position: 0, serverId: "s1", createdAt: "2026-12-14T09:00:00.000Z" };
const NOW = new Date("2026-12-14T12:00:00.000Z");
const inMinutes = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

describe("the workspace of a member a moderator acts on", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (lang: Lang = "en", initialTimeout: { until: string; reason: string } | null = null) =>
    act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <DebugProvider>
            <PresenceProvider>
              <ServerWorkspace
                serverId="s1"
                header={<h1>Crew</h1>}
                initialChannels={[channel]}
                channelId="c1"
                currentMember={me}
                isRestricted={false}
                initialMembers={people}
                initialUnread={{}}
                otherMentions={0}
                initialTimeout={initialTimeout}
              />
            </PresenceProvider>
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  const emit = (event: WireEvent) => act(async () => FakeEventSource.latest.emit(event));
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const note = () => container.querySelector(".notice")?.textContent ?? null;
  const composer = () => container.querySelector("textarea");
  const timedout = (until: string | null, reason: string | null, userId = "u-me"): WireEvent => ({ type: "member.timedout", userId, until, reason });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(NOW);
    FakeEventSource.instances = [];
    router.push.mockClear();
    router.replace.mockClear();
    router.refresh.mockClear();
    Element.prototype.scrollTo = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/members")) return { ok: true, status: 200, json: async () => ({ members: people.map((user) => ({ user })) }) };
        if (url.endsWith("/unread")) return { ok: true, status: 200, json: async () => ({ channels: {} }) };
        if (url.includes("/messages")) return { ok: true, status: 200, json: async () => ({ messages: [] }) };
        if (url.endsWith("/api/presence")) return { ok: true, status: 204, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ channels: [channel] }) };
      }),
    );
    vi.stubGlobal("EventSource", FakeEventSource);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const open = async (lang: Lang = "en", initialTimeout: { until: string; reason: string } | null = null) => {
    await render(lang, initialTimeout);
    await act(async () => FakeEventSource.latest.open());
  };

  it("writes in the composer when nobody has acted", async () => {
    await open();
    expect(composer()).not.toBeNull();
    expect(note()).toBeNull();
  });

  it("swaps the composer for the note, with the reason, when a time-out arrives", async () => {
    await open();
    await emit(timedout(inMinutes(10), "Cool off"));
    expect(composer()).toBeNull();
    expect(note()).toContain("You are timed out until");
    expect(note()).toContain("Reason: Cool off");
  });

  it("says it in Swedish", async () => {
    await open("sv");
    await emit(timedout(inMinutes(10), "Lugna ner dig"));
    expect(composer()).toBeNull();
    expect(note()).toContain("Du är tystad till");
    expect(note()).toContain("Lugna ner dig");
  });

  it("is already in place when the page is made for someone timed out", async () => {
    await open("en", { until: inMinutes(5), reason: "Spam" });
    expect(composer()).toBeNull();
    expect(note()).toContain("Reason: Spam");
  });

  it("ignores the time-out of someone else", async () => {
    await open();
    await emit(timedout(inMinutes(10), "Spam", "u-anna"));
    expect(composer()).not.toBeNull();
    expect(note()).toBeNull();
  });

  it("brings the composer back at once when a moderator lifts it", async () => {
    await open();
    await emit(timedout(inMinutes(10), "Cool off"));
    await emit(timedout(null, null));
    expect(composer()).not.toBeNull();
    expect(note()).toBeNull();
  });

  it("brings the composer back at the moment the time-out ends, with no check before then", async () => {
    await open();
    await emit(timedout(inMinutes(10), "Cool off"));

    await advance(9 * 60_000 + 59_000);
    expect(composer()).toBeNull();
    await advance(1_001);
    expect(composer()).not.toBeNull();
    expect(note()).toBeNull();
  });

  it("sets one timer for the end, and one more for a new time-out replacing the old", async () => {
    await open();
    const before = vi.getTimerCount();
    await emit(timedout(inMinutes(10), "First"));
    await emit(timedout(inMinutes(60), "Longer"));
    // The first timer was cleared, so there is one for the time-out, not two
    expect(vi.getTimerCount()).toBe(before + 1);
    await advance(11 * 60_000);
    expect(composer()).toBeNull();
    expect(note()).toContain("Reason: Longer");
    await advance(50 * 60_000);
    expect(composer()).not.toBeNull();
  });

  it("asks the page again when the member is banned or removed, so they read why", async () => {
    await open();
    await emit({ type: "member.removed", userId: "u-me" });
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not ask again when somebody else is removed", async () => {
    await open();
    await emit({ type: "member.removed", userId: "u-anna" });
    expect(router.refresh).not.toHaveBeenCalled();
  });
});
