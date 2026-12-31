import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  useMessageStream,
  RECONNECTING_NOTE_AFTER_MS,
  POLL_FALLBACK_AFTER_MS,
  POLL_FALLBACK_INTERVAL_MS,
} from "@/components/chat/useMessageStream";
import type { RealtimeEvent } from "@/lib/realtime/bus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHANNEL_GONE = { type: "channel.deleted", channel: { id: "c9" } } as unknown as RealtimeEvent;

/** The part of the browser's EventSource the hook uses, with test controls for what the network does to it. */
class FakeEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances: FakeEventSource[] = [];

  readyState = FakeEventSource.CONNECTING;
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

  /** The connection is established. */
  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.();
  }

  /** The connection dropped; the browser keeps the object and retries by itself. */
  drop() {
    if (this.readyState === FakeEventSource.CLOSED) return; // closed by the page: the browser neither retries nor reports
    this.readyState = FakeEventSource.CONNECTING;
    this.onerror?.();
  }

  /** The answer was not an event stream (a 502, a 403): the browser gives up for good. */
  fail() {
    this.readyState = FakeEventSource.CLOSED;
    this.onerror?.();
  }

  /** An event the server sends that is not one of the bus's. */
  emitRaw(type: string, data: unknown) {
    if (this.readyState === FakeEventSource.CLOSED) return;
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }

  emit(event: RealtimeEvent) {
    if (this.readyState === FakeEventSource.CLOSED) return;
    for (const listener of this.listeners.get(event.type) ?? []) listener({ data: JSON.stringify(event) });
  }

  static get latest() {
    return FakeEventSource.instances[FakeEventSource.instances.length - 1];
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const removedSelf: RealtimeEvent = { type: "member.removed", userId: "user-me", memberId: "member-me" };
const removedOther: RealtimeEvent = { type: "member.removed", userId: "user-other", memberId: "member-other" };

describe("useMessageStream", () => {
  let container: HTMLDivElement;
  let root: Root;
  let loadPage: ReturnType<typeof vi.fn<() => Promise<string[]>>>;
  let log: string[];
  let onPage: (page: string[]) => void;
  let onEvent: (event: RealtimeEvent) => void;
  let reload: () => void;

  function Probe({ serverId = "server-a" }: { serverId?: string }) {
    const stream = useMessageStream({ serverId, userId: "user-me", loadPage, onPage, onEvent });
    const { reconnecting } = stream;
    reload = stream.reload;
    return <span data-reconnecting={String(reconnecting)} />;
  }

  const reconnecting = () => container.querySelector("span")!.dataset.reconnecting === "true";
  const advance = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  const settle = () => act(async () => void (await Promise.resolve()));

  async function mount(serverId?: string) {
    await act(async () => root.render(<Probe serverId={serverId} />));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.instances = [];
    log = [];
    loadPage = vi.fn(async () => ["page"]);
    onPage = (page) => log.push("page:" + page.join(","));
    onEvent = (event) => log.push("event:" + event.type);
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens one stream for the server and fetches the recent page on mount", async () => {
    await mount();

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.latest.url).toBe("/api/servers/server-a/stream");
    expect(loadPage).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["page:page"]);
  });

  describe("when the server closes the stream for a newer one", () => {
    const superseded = () => FakeEventSource.latest.emitRaw("stream.superseded", { type: "stream.superseded" });

    it("makes no new stream by itself within a minute, however the connection ends", async () => {
      await mount();
      await act(async () => FakeEventSource.latest.open());
      await settle();
      const first = FakeEventSource.latest;

      // What the server does: the last event, then the end of the response.
      await act(async () => {
        superseded();
        first.drop();
      });
      await advance(60_000);

      expect(FakeEventSource.instances).toHaveLength(1);
      expect(first.readyState).toBe(FakeEventSource.CLOSED);
      expect(reconnecting()).toBe(false);
      // No fetching on a timer either: the tab keeps the list it has.
      expect(loadPage).toHaveBeenCalledTimes(2);
    });

    it("connects once when the tab is shown again, and not when it is hidden", async () => {
      await mount();
      await act(async () => FakeEventSource.latest.open());
      await act(async () => superseded());

      const visibility = (state: "visible" | "hidden") => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      await act(async () => visibility("hidden"));
      expect(FakeEventSource.instances).toHaveLength(1);
      await act(async () => visibility("visible"));
      expect(FakeEventSource.instances).toHaveLength(2);
      await act(async () => visibility("visible"));
      expect(FakeEventSource.instances).toHaveLength(2);

      // The new stream works as any: it fetches the page when it opens.
      loadPage.mockClear();
      await act(async () => FakeEventSource.latest.open());
      expect(loadPage).toHaveBeenCalledTimes(1);
    });

    it("connects again when the person acts (reload), once", async () => {
      await mount();
      await act(async () => FakeEventSource.latest.open());
      await act(async () => superseded());

      await act(async () => reload());
      await act(async () => reload());

      expect(FakeEventSource.instances).toHaveLength(2);
    });

    it("keeps reconnecting after an ordinary failure", async () => {
      await mount();
      await act(async () => FakeEventSource.latest.open());
      await act(async () => FakeEventSource.latest.fail());
      await advance(3_000);

      expect(FakeEventSource.instances).toHaveLength(2);
    });
  });

  it("hands the channel events of the server to the list, whichever channel the viewer shows", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    await settle();
    log.length = 0;
    const channel = { id: "c2", name: "critique", position: 1, serverId: "server-a", createdAt: "2026-12-14T09:00:00.000Z" };

    await act(async () => {
      FakeEventSource.latest.emit({ type: "channel.created", channel });
      FakeEventSource.latest.emit({ type: "channel.updated", channel: { ...channel, name: "reviews" } });
      FakeEventSource.latest.emit({ type: "channel.deleted", channel });
    });

    expect(log).toEqual(["event:channel.created", "event:channel.updated", "event:channel.deleted"]);
  });

  it("hands on no message and no reaction: the server knows none, so one it sends is not listened to", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    await settle();
    log.length = 0;

    await act(async () => {
      for (const type of ["message.created", "message.updated", "message.deleted", "reaction.added", "reaction.removed"]) FakeEventSource.latest.emitRaw(type, { type, message: { id: "m1", content: "words" } });
      FakeEventSource.latest.emit(CHANNEL_GONE);
    });

    expect(log).toEqual(["event:channel.deleted"]);
  });

  it("reload fetches the page again over the open connection: the same stream, no new one", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    await settle();
    expect(loadPage).toHaveBeenCalledTimes(2);
    log.length = 0;

    await act(async () => reload());
    await settle();

    expect(loadPage).toHaveBeenCalledTimes(3);
    expect(log).toEqual(["page:page"]);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.latest.readyState).toBe(FakeEventSource.OPEN);
  });

  it("reload does nothing once the hook is gone", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    const stale = reload;
    await act(async () => root.render(<span />));
    const calls = loadPage.mock.calls.length;

    stale();

    expect(loadPage).toHaveBeenCalledTimes(calls);
  });

  it("fetches the page again each time the stream connects, so a reconnect leaves no gap", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    expect(loadPage).toHaveBeenCalledTimes(2);

    await act(async () => FakeEventSource.latest.drop());
    await act(async () => FakeEventSource.latest.open());
    expect(loadPage).toHaveBeenCalledTimes(3);
  });

  it("sets no timer while connected: nothing polls", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    await settle();

    expect(vi.getTimerCount()).toBe(0);
    await advance(10 * 60_000);
    expect(loadPage).toHaveBeenCalledTimes(2); // mount and open, and no more
  });

  it("applies an event at once when no page is being fetched", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    await settle();
    log.length = 0;

    await act(async () =>
      FakeEventSource.latest.emit(CHANNEL_GONE)
    );

    expect(log).toEqual(["event:channel.deleted"]);
  });

  it("holds an event that arrives while the page is being fetched and applies it after the page", async () => {
    const page = deferred<string[]>();
    loadPage.mockReturnValue(page.promise);
    await mount();
    await act(async () => FakeEventSource.latest.open());

    await act(async () =>
      FakeEventSource.latest.emit(CHANNEL_GONE)
    );
    expect(log).toEqual([]);

    await act(async () => page.resolve(["fresh"]));
    expect(log).toEqual(["page:fresh", "event:channel.deleted"]);
  });

  it("uses only the newest page when an older answer arrives late", async () => {
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    loadPage.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await mount(); // the page of the mount
    await act(async () => FakeEventSource.latest.open()); // the page of the connect

    await act(async () => second.resolve(["newer"]));
    await act(async () => first.resolve(["older"]));

    expect(log).toEqual(["page:newer"]);
  });

  it("shows nothing at first, the reconnecting line after 3 s without a connection, and hides it on connect", async () => {
    await mount();
    expect(reconnecting()).toBe(false);

    await advance(RECONNECTING_NOTE_AFTER_MS - 1);
    expect(reconnecting()).toBe(false);
    await advance(1);
    expect(reconnecting()).toBe(true);

    await act(async () => FakeEventSource.latest.open());
    expect(reconnecting()).toBe(false);
  });

  it("shows nothing for a blink of a drop that heals within 3 s", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());

    await act(async () => FakeEventSource.latest.drop());
    await advance(2_000);
    await act(async () => FakeEventSource.latest.open());
    await advance(5_000);

    expect(reconnecting()).toBe(false);
  });

  it("falls back to fetching the page every 5 s after 30 s without a connection, until it reconnects", async () => {
    await mount(); // never opens
    expect(loadPage).toHaveBeenCalledTimes(1);

    await advance(POLL_FALLBACK_AFTER_MS - 1);
    expect(loadPage).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(loadPage).toHaveBeenCalledTimes(2);
    await advance(POLL_FALLBACK_INTERVAL_MS);
    expect(loadPage).toHaveBeenCalledTimes(3);
    await advance(POLL_FALLBACK_INTERVAL_MS);
    expect(loadPage).toHaveBeenCalledTimes(4);

    await act(async () => FakeEventSource.latest.open()); // one fetch for the connect
    expect(loadPage).toHaveBeenCalledTimes(5);
    await advance(60_000);
    expect(loadPage).toHaveBeenCalledTimes(5); // the polling has stopped
  });

  it("counts the 30 s from when the connection dropped, not from the mount", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    await advance(10 * 60_000);
    const calls = loadPage.mock.calls.length;

    await act(async () => FakeEventSource.latest.drop());
    await advance(POLL_FALLBACK_AFTER_MS - 1);
    expect(loadPage).toHaveBeenCalledTimes(calls);
    await advance(1);
    expect(loadPage).toHaveBeenCalledTimes(calls + 1);
  });

  it("makes a new stream when the browser gives up on the old one, waiting longer each time", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.fail());
    expect(FakeEventSource.instances).toHaveLength(1);

    await advance(2_999);
    expect(FakeEventSource.instances).toHaveLength(1);
    await advance(1);
    expect(FakeEventSource.instances).toHaveLength(2);

    await act(async () => FakeEventSource.latest.fail());
    await advance(5_999);
    expect(FakeEventSource.instances).toHaveLength(2);
    await advance(1);
    expect(FakeEventSource.instances).toHaveLength(3);

    await act(async () => FakeEventSource.latest.open());
    await act(async () => FakeEventSource.latest.fail());
    await advance(3_000); // the wait starts over after a connection
    expect(FakeEventSource.instances).toHaveLength(4);
  });

  it("does not make a second stream for a drop the browser retries itself", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());
    await act(async () => FakeEventSource.latest.drop());
    await advance(20_000);

    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("stops for good when the viewer's own membership is removed", async () => {
    await mount();
    const stream = FakeEventSource.latest;
    await act(async () => stream.open());
    await settle();
    log.length = 0;

    await act(async () => stream.emit(removedSelf));

    expect(log).toEqual(["event:member.removed"]); // still applied: the messages lose their author
    expect(stream.readyState).toBe(FakeEventSource.CLOSED);
    expect(vi.getTimerCount()).toBe(0);
    const calls = loadPage.mock.calls.length;
    await advance(10 * 60_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(loadPage).toHaveBeenCalledTimes(calls);
    expect(reconnecting()).toBe(false);
  });

  it("does not stop when someone else is removed", async () => {
    await mount();
    await act(async () => FakeEventSource.latest.open());

    await act(async () => FakeEventSource.latest.emit(removedOther));

    expect(FakeEventSource.latest.readyState).toBe(FakeEventSource.OPEN);
    expect(log).toContain("event:member.removed");
  });

  it("tries a failed page fetch again after a wait, while the stream is up", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    loadPage.mockRejectedValueOnce(new Error("500")).mockRejectedValueOnce(new Error("500"));
    await mount();
    await act(async () => FakeEventSource.latest.open());
    expect(loadPage).toHaveBeenCalledTimes(2);
    expect(log).toEqual([]);

    await advance(3_000);
    expect(loadPage).toHaveBeenCalledTimes(3);
    expect(log).toEqual(["page:page"]);

    await advance(10 * 60_000); // it succeeded: no more tries
    expect(loadPage).toHaveBeenCalledTimes(3);
  });

  it("closes the stream and clears every timer when the list goes away", async () => {
    await mount();
    const stream = FakeEventSource.latest;
    await act(async () => root.unmount());

    expect(stream.readyState).toBe(FakeEventSource.CLOSED);
    expect(vi.getTimerCount()).toBe(0);

    root = createRoot(container); // for afterEach
  });

  it("opens a new stream for another server", async () => {
    await mount("server-a");
    const first = FakeEventSource.latest;
    await mount("server-b");

    expect(first.readyState).toBe(FakeEventSource.CLOSED);
    expect(FakeEventSource.latest.url).toBe("/api/servers/server-b/stream");
  });
});
