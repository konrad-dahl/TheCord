// The voice interface in the browser, on a fake media connection: joining and leaving, the microphone that follows the
// person's own choices and the moderators', who is speaking, what happens when the connection drops or the server
// moves or removes the person, the room's list with the buttons an owner and a moderator get, and the channel list's
// voice channels. No media server and no microphone are involved: the transport is a stand-in that records what it is told.
import { act, useCallback, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberRole } from "@prisma/client";
import ChannelList from "@/components/chat/ChannelList";
import VoiceDock from "@/components/chat/VoiceDock";
import VoicePanel from "@/components/chat/VoicePanel";
import { useVoice, type VoiceConnection } from "@/components/chat/useVoice";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import type { PublicUser } from "@/lib/public-user";
import type { RealtimeChannel, RealtimeVoiceParticipant, WireEvent } from "@/lib/realtime/bus";
import { applyVoiceEvent, voiceFromList, type VoiceHeard, type VoiceState } from "@/lib/voice/state";
import type { VoiceTransport, VoiceTransportFactory, VoiceTransportHandlers } from "@/lib/voice/transport";
import type { VoiceBlocked, VoiceKeySignal, VoiceKeySource, VoiceRefusal } from "@/lib/voice/types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const channel = (id: string, name: string, kind: "TEXT" | "VOICE", position: number): RealtimeChannel => ({
  id,
  name,
  position,
  topic: null,
  kind,
  serverId: "s1",
  createdAt: "2026-12-15T09:00:00.000Z",
});
const channels = [channel("text", "general", "TEXT", 0), channel("lounge", "lounge", "VOICE", 1), channel("booth", "booth", "VOICE", 2)];

const user = (id: string, name: string): PublicUser => ({ id, name, avatarId: null });
const members = [user("me", "Mona"), user("bob", "Bob"), user("carla", "Carla"), user("alice", "Alice")];

const person = (userId: string, channelId: string, role: MemberRole = "GUEST", extra: Partial<RealtimeVoiceParticipant> = {}): RealtimeVoiceParticipant => ({
  userId,
  channelId,
  memberId: `member-${userId}`,
  role,
  muted: false,
  deafened: false,
  serverMuted: false,
  joinedAt: "2026-12-15T09:00:00.000Z",
  ...extra,
});

/** What every connection is made with: this device and the key it holds. */
const ENCRYPTION = { self: { userId: "me", deviceId: "phone" }, key: expect.objectContaining({ groupId: "g1", epoch: 4 }) };

/** A media connection that does nothing and remembers what it was asked. */
function fakeMedia() {
  const made: ({ handlers: VoiceTransportHandlers } & Record<"connect" | "rekey" | "suspend" | "setMicrophone" | "setCapture" | "setDeafened" | "disconnect", ReturnType<typeof vi.fn>>)[] = [];
  const factory: VoiceTransportFactory = (handlers) => {
    const transport = {
      handlers,
      connect: vi.fn(async () => {}),
      rekey: vi.fn(async () => {}),
      suspend: vi.fn(async () => {}),
      setMicrophone: vi.fn(async () => {}),
      setCapture: vi.fn(async () => {}),
      setDeafened: vi.fn(),
      disconnect: vi.fn(async () => {}),
    };
    made.push(transport);
    return transport satisfies VoiceTransport;
  };
  return { factory, made, last: () => made[made.length - 1] };
}

/** The person's device behind a call: where it stands, the epoch the group is in, and what it is asked. */
function fakeDevice() {
  const listeners = new Set<(signal: VoiceKeySignal) => void>();
  const device = {
    epoch: 4,
    blocked: undefined as VoiceBlocked | undefined,
    unvouched: undefined as string[] | undefined,
    lingering: undefined as true | undefined,
    refused: undefined as VoiceRefusal | undefined,
    offline: false,
    asked: [] as string[],
    listeners,
    tell: (signal: VoiceKeySignal) => act(async () => listeners.forEach((listener) => listener(signal))),
    moveTo: (epoch: number) => {
      device.epoch = epoch;
      return device.tell({ type: "epoch", groupId: "g1", epoch });
    },
  };
  const source: VoiceKeySource = {
    enter: async () => (device.refused ? { refused: device.refused } : { self: { userId: "me", deviceId: "phone" } }),
    key: async (channelId) => {
      device.asked.push(channelId);
      if (device.offline) throw new Error("offline");
      return { groupId: "g1", epoch: device.epoch, key: {} as CryptoKey, devices: [], ...(device.blocked && { blocked: device.blocked }), ...(device.unvouched && { unvouched: device.unvouched }), ...(device.lingering && { lingering: device.lingering }) };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return Object.assign(device, { source });
}

interface Seen {
  connection: VoiceConnection;
  voice: VoiceState;
  dispatch: (event: WireEvent | VoiceHeard) => void;
}

/** A join is named by a random id, and what a device leaves is that one. */
const SEAT = expect.stringMatching(/^[0-9a-f-]{36}$/);
const LEFT_LOUNGE = expect.stringMatching(/^\/api\/servers\/s1\/channels\/lounge\/voice\?seat=[0-9a-f-]{36}$/);
const AGAIN = (why: string) => ({ why, since: "2026-12-15T09:00:00.000Z", muted: false, deafened: false });

describe("voice in the browser", () => {
  let container: HTMLDivElement;
  let root: Root;
  let seen: Seen;
  let media: ReturnType<typeof fakeMedia>;
  /** The device of a person who is in the group, which every test has that says nothing else. */
  let standing: ReturnType<typeof fakeDevice>;
  let requests: { method: string; path: string; body: Record<string, unknown> | null }[];
  // What the server answers to a join
  let joinAnswer: { status: number; body: Record<string, unknown> };
  let moderationStatus = 200;

  function Harness({ factory, initial, role, withDock, encryption }: { factory: VoiceTransportFactory | null; initial: RealtimeVoiceParticipant[]; role: MemberRole; withDock?: boolean; encryption: VoiceKeySource | null }) {
    const [voice, setVoice] = useState(() => voiceFromList(initial));
    const dispatch = useCallback((event: WireEvent | VoiceHeard) => setVoice((prev) => applyVoiceEvent(prev, event)), []);
    const connection = useVoice({ serverId: "s1", userId: "me", self: voice.participants.me, createTransport: factory, dispatch, encryption });
    useLayoutEffect(() => {
      seen = { connection, voice, dispatch };
    });
    const room = connection.channelId ? channels.find((c) => c.id === connection.channelId) : undefined;
    return (
      <>
        <VoicePanel serverId="s1" channel={channels[1]} channels={channels} voice={voice} members={members} currentUserId="me" currentRole={role} connection={connection} />
        {withDock && room && <VoiceDock serverId="s1" channel={room} self={voice.participants.me} voice={voice} members={members} connection={connection} />}
      </>
    );
  }

  async function mount(options: { factory?: VoiceTransportFactory | null; initial?: RealtimeVoiceParticipant[]; role?: MemberRole; lang?: Lang; withDock?: boolean; encryption?: VoiceKeySource | null } = {}) {
    await act(async () =>
      root.render(
        <I18nProvider lang={options.lang ?? "en"}>
          <Harness factory={options.factory === undefined ? media.factory : options.factory} initial={options.initial ?? []} role={options.role ?? "GUEST"} withDock={options.withDock} encryption={options.encryption === undefined ? standing.source : options.encryption} />
        </I18nProvider>,
      ),
    );
  }

  const text = () => container.textContent ?? "";
  const buttonByText = (label: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);
  const buttonByLabel = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const click = (el: Element | null | undefined) => act(async () => void (el as HTMLElement).click());
  const join = async () => click(buttonByText("Join the call"));
  const sent = (method: string) => requests.filter((r) => r.method === method);

  beforeEach(() => {
    media = fakeMedia();
    standing = fakeDevice();
    requests = [];
    moderationStatus = 200;
    joinAnswer = {
      status: 200,
      body: { url: "wss://voice.example.test", token: "tok-1", canSpeak: true, participant: person("me", "lounge") },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: { method?: string; body?: string } = {}) => {
        const method = init.method ?? "GET";
        const body = init.body ? JSON.parse(init.body) : null;
        requests.push({ method, path, body });
        const ok = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data });
        if (method === "POST") return ok(joinAnswer.body, joinAnswer.status);
        if (method === "PATCH" && path.includes("/members/")) return ok({ success: true }, moderationStatus);
        if (method === "PATCH") {
          // The server's side of muting and deafening: it answers with the person as it now stands
          const room = path.match(/channels\/([^/]+)\/voice/)![1];
          const current = seen.voice.participants.me ?? person("me", room);
          return ok({ participant: { ...current, ...(body.muted !== undefined ? { muted: body.muted } : {}), ...(body.deafened !== undefined ? { deafened: body.deafened } : {}) } });
        }
        return ok({ success: true });
      }),
    );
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

  describe("the sound settings", () => {
    const words = dictionary.en.voice.sound;
    const studio = { id: "studio", label: "Line In (USB)" };
    let devices: { kind: string; deviceId: string; label: string }[];
    let bus: EventTarget;
    const open = () => click(buttonByText(words.title));
    const picker = () => container.querySelector<HTMLSelectElement>(".sound-select")!;
    const input = (id: string, label: string) => ({ kind: "audioinput", deviceId: id, label });
    const pick = (value: string) =>
      act(async () => {
        picker().value = value;
        picker().dispatchEvent(new Event("change", { bubbles: true }));
      });

    beforeEach(() => {
      localStorage.clear();
      devices = [input("default", "Default - Webcam"), input("webcam", "Webcam"), input(studio.id, studio.label)];
      bus = Object.assign(new EventTarget(), { enumerateDevices: async () => devices });
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: bus });
    });
    afterEach(() => {
      localStorage.clear();
      delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    });

    it("hands a choice to the call and keeps it in this browser, and tells the server nothing", async () => {
      await mount();
      await join();
      await open();
      const before = requests.length;
      await pick(studio.id);
      await click(buttonByLabel(words.noiseSuppression.label));
      const choice = { microphone: studio, echoCancellation: true, noiseSuppression: false, autoGainControl: true };
      expect(media.last().setCapture).toHaveBeenLastCalledWith(choice);
      expect(JSON.parse(localStorage.getItem("sound-settings")!)).toEqual(choice);
      expect(requests).toHaveLength(before);

      // The next call begins with it
      await click(buttonByText("Leave the call"));
      await join();
      expect(media.made).toHaveLength(2);
      expect(media.last().setCapture.mock.calls).toEqual([[choice]]);
      // Back at the start there is nothing to keep
      await pick("");
      await click(buttonByLabel(words.noiseSuppression.label));
      expect(localStorage.getItem("sound-settings")).toBeNull();
    });

    it("says that the names are not known before the browser has given a microphone", async () => {
      devices = [input("", "")];
      await mount();
      await open();
      expect(picker().disabled).toBe(true);
      expect(text()).toContain(words.unnamed);
      // Given one, it is asked again
      devices = [input("webcam", "Webcam")];
      await join();
      await act(async () => media.last().handlers.onMicrophone!("Webcam"));
      expect(picker().disabled).toBe(false);
      expect(text()).toContain(words.inUse("Webcam"));
    });

    it("says that the chosen microphone is unplugged and which one is in use, and follows the list", async () => {
      localStorage.setItem("sound-settings", JSON.stringify({ microphone: studio }));
      await mount();
      await join();
      await open();
      await act(async () => media.last().handlers.onMicrophone!("Webcam"));
      devices = [input("webcam", "Webcam")];
      await act(async () => void bus.dispatchEvent(new Event("devicechange")));
      expect(text()).toContain(words.missing(studio.label, "Webcam"));
      expect(picker().value).toBe(studio.id);
      devices = [...devices, input(studio.id, studio.label)];
      await act(async () => void bus.dispatchEvent(new Event("devicechange")));
      expect(text()).not.toContain("not connected");
    });
  });

  describe("joining", () => {
    it("asks the server for a token, connects with it and shows the buttons of a person in the room", async () => {
      await mount();
      expect(buttonByText("Join the call")).toBeTruthy();
      await join();

      expect(sent("POST")).toEqual([{ method: "POST", path: "/api/servers/s1/channels/lounge/voice", body: { deviceId: "phone", voiceE2ee: 1, seat: SEAT } }]);
      expect(media.last().connect).toHaveBeenCalledWith("wss://voice.example.test", "tok-1", ENCRYPTION);
      expect(seen.connection).toMatchObject({ channelId: "lounge", status: "connected", canSpeak: true });
      expect(buttonByText("Mute")).toBeTruthy();
      expect(buttonByText("Turn off sound")).toBeTruthy();
      expect(buttonByText("Leave the call")).toBeTruthy();
      // Red words are for a button with no fill: on the amber one they cannot be read
      expect(buttonByText("Leave the call")!.classList.contains("btn-ghost")).toBe(true);
      expect(buttonByText("Join the call")).toBeUndefined();
      // The person is in the list at once, with "you" beside the name
      expect(container.querySelector(".voice-room")!.textContent).toContain("Mona (you)");
    });

    it("opens the microphone for a person who may speak", async () => {
      await mount();
      await join();
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(true);
      expect(media.last().setDeafened).toHaveBeenLastCalledWith(false);
    });

    it("keeps the microphone shut for someone who may only listen, and says so", async () => {
      joinAnswer.body = { ...joinAnswer.body, canSpeak: false };
      await mount();
      await join();
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(false);
      expect(text()).toContain("You can listen here but not speak in this server.");
      expect(buttonByText("Mute")!.disabled).toBe(true);
    });

    it("says that calls are not enabled when the build has no media connection, and asks the server for nothing", async () => {
      await mount({ factory: null });
      await join();
      expect(requests).toEqual([]);
      expect(text()).toContain(dictionary.en.voice.noMedia);
      expect(seen.connection.channelId).toBeNull();
    });

    it("says when voice is not set up (503)", async () => {
      joinAnswer = { status: 503, body: { error: "Voice is not available" } };
      await mount();
      await join();
      expect(text()).toContain(dictionary.en.voice.unavailable);
      expect(media.made).toHaveLength(0);
      expect(buttonByText("Join the call")).toBeTruthy();
    });

    it("says when the person is timed out, with when it ends and why", async () => {
      joinAnswer = { status: 403, body: { error: "timed_out", until: "2026-12-16T10:00:00.000Z", reason: "Shouting" } };
      await mount();
      await join();
      expect(text()).toContain("you cannot join voice. Reason: Shouting");
      expect(media.made).toHaveLength(0);
    });

    it("takes the person out again when the media server cannot be reached", async () => {
      media = fakeMedia();
      const failing: VoiceTransportFactory = (handlers) => {
        const transport = media.factory(handlers);
        (transport.connect as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("no route"));
        return transport;
      };
      await mount({ factory: failing });
      await join();
      expect(sent("DELETE")).toEqual([{ method: "DELETE", path: LEFT_LOUNGE, body: null }]);
      expect(text()).toContain(dictionary.en.voice.connect);
      expect(seen.voice.participants.me).toBeUndefined();
      expect(seen.connection.status).toBe("idle");
    });
  });

  describe("a person who joined while a moderator had muted them", () => {
    beforeEach(() => {
      joinAnswer.body = {
        url: "wss://voice.example.test",
        token: "tok-1",
        canSpeak: false,
        canSpeakIfUnmuted: true,
        participant: person("me", "lounge", "GUEST", { serverMuted: true }),
      };
    });

    it("keeps the microphone shut while the mute holds, and opens it when a moderator lifts it", async () => {
      await mount();
      await join();
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(false);
      expect(text()).toContain("A moderator muted you.");
      expect(buttonByText("Mute")!.disabled).toBe(true);

      await act(async () => seen.dispatch({ type: "voice.updated", participant: person("me", "lounge") }));
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(true);
      expect(text()).not.toContain("A moderator muted you.");
      expect(buttonByText("Mute")!.disabled).toBe(false);
    });

    it("stays a listener when the server's own rule is what keeps them quiet", async () => {
      joinAnswer.body = { ...joinAnswer.body, canSpeakIfUnmuted: false };
      await mount();
      await join();
      await act(async () => seen.dispatch({ type: "voice.updated", participant: person("me", "lounge") }));
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(false);
      expect(text()).toContain("You can listen here but not speak in this server.");
    });
  });

  describe("what the browser holds back", () => {
    it("says so when the browser refuses the microphone, and tries again when the person mutes and unmutes", async () => {
      await mount();
      await join();
      const first = media.last();
      // Closing and opening the microphone again is the retry; the browser's refusal comes on the open
      await click(buttonByText("Mute"));
      first.setMicrophone.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
      await click(buttonByText("Unmute"));
      expect(text()).toContain(dictionary.en.voice.microphone);

      // The next open goes through and the sentence goes
      await click(buttonByText("Mute"));
      await click(buttonByText("Unmute"));
      expect(first.setMicrophone).toHaveBeenLastCalledWith(true);
      expect(text()).not.toContain(dictionary.en.voice.microphone);
    });

    it("does not call a refused close a problem: a person who muted is not asked to allow anything", async () => {
      await mount();
      await join();
      media.last().setMicrophone.mockRejectedValue(new Error("no device"));
      await click(buttonByText("Mute"));
      expect(text()).not.toContain(dictionary.en.voice.microphone);
    });

    it("asks for a tap when the browser will not start the sound, and starts it from that tap", async () => {
      await mount({ withDock: true });
      await join();
      expect(buttonByText("Turn on sound")).toBeUndefined();

      await act(async () => media.last().handlers.onAudioBlocked?.(true));
      expect(seen.connection.audioBlocked).toBe(true);
      expect(text()).toContain(dictionary.en.voice.soundBlocked);

      const startAudio = vi.fn(async () => {});
      (media.last() as unknown as VoiceTransport).startAudio = startAudio;
      await click(buttonByText("Turn on sound"));
      expect(startAudio).toHaveBeenCalledTimes(1);

      await act(async () => media.last().handlers.onAudioBlocked?.(false));
      expect(seen.connection.audioBlocked).toBe(false);
      expect(buttonByText("Turn on sound")).toBeUndefined();
    });

    it("puts the same tap in the dock, and says it in Swedish", async () => {
      await mount({ withDock: true, lang: "sv" });
      await click(buttonByText(dictionary.sv.voice.join));
      await act(async () => media.last().handlers.onAudioBlocked?.(true));
      expect(container.querySelectorAll(`button[aria-label="${dictionary.sv.voice.enableSound}"]`)).toHaveLength(1);
      expect(buttonByText(dictionary.sv.voice.enableSound)).toBeTruthy();
      expect(text()).toContain(dictionary.sv.voice.soundBlocked);
    });

    it("forgets the blocked sound when the person leaves", async () => {
      await mount();
      await join();
      await act(async () => media.last().handlers.onAudioBlocked?.(true));
      await click(buttonByText("Leave the call"));
      expect(seen.connection.audioBlocked).toBe(false);
      expect(text()).not.toContain(dictionary.en.voice.soundBlocked);
    });

    it("ignores what a connection that was let go of says about the sound", async () => {
      await mount();
      await join();
      const old = media.last();
      await click(buttonByText("Leave the call"));
      await act(async () => old.handlers.onAudioBlocked?.(true));
      expect(seen.connection.audioBlocked).toBe(false);
    });
  });

  describe("muting and deafening", () => {
    beforeEach(async () => {
      await mount();
      await join();
    });

    it("mutes: the server is told, the microphone closes, and the button offers to unmute", async () => {
      await click(buttonByText("Mute"));
      expect(sent("PATCH")).toEqual([{ method: "PATCH", path: "/api/servers/s1/channels/lounge/voice", body: { muted: true } }]);
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(false);
      expect(buttonByText("Unmute")).toBeTruthy();
      expect(container.querySelector(".voice-room .voice-mark")).toBeTruthy();

      await click(buttonByText("Unmute"));
      expect(sent("PATCH").at(-1)!.body).toEqual({ muted: false });
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(true);
    });

    it("deafens: the sound goes off and the microphone with it, and it comes back with undeafen", async () => {
      await click(buttonByText("Turn off sound"));
      expect(sent("PATCH")[0].body).toEqual({ deafened: true });
      expect(media.last().setDeafened).toHaveBeenLastCalledWith(true);
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(false);

      await click(buttonByText("Turn on sound"));
      expect(media.last().setDeafened).toHaveBeenLastCalledWith(false);
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(true);
    });

    it("keeps the microphone shut after undeafening when the person had muted themselves", async () => {
      await click(buttonByText("Mute"));
      await click(buttonByText("Turn off sound"));
      await click(buttonByText("Turn on sound"));
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(false);
    });

    it("closes the microphone when a moderator mutes the person, and the person cannot open it", async () => {
      await act(async () => seen.dispatch({ type: "voice.updated", participant: person("me", "lounge", "GUEST", { serverMuted: true }) }));
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(false);
      expect(buttonByText("Mute")!.disabled).toBe(true);
      expect(text()).toContain("A moderator muted you.");

      await act(async () => seen.dispatch({ type: "voice.updated", participant: person("me", "lounge") }));
      expect(media.last().setMicrophone).toHaveBeenLastCalledWith(true);
      expect(text()).not.toContain("A moderator muted you.");
    });
  });

  describe("speaking", () => {
    it("rings the picture of whoever is heard speaking, and writes it for a screen reader", async () => {
      await mount({ initial: [person("bob", "lounge")] });
      expect(container.querySelector(".voice-member.is-speaking")).toBeNull();
      await act(async () => seen.dispatch({ type: "voice.heard", channelId: "lounge", userId: "bob", speaking: true }));
      const row = container.querySelector(".voice-member.is-speaking")!;
      expect(row.textContent).toContain("Bob");
      expect(row.querySelector(".sr-only")!.textContent).toBe("speaking");
      await act(async () => seen.dispatch({ type: "voice.heard", channelId: "lounge", userId: "bob", speaking: false }));
      expect(container.querySelector(".voice-member.is-speaking")).toBeNull();
    });
  });

  describe("leaving", () => {
    it("tells the server, lets go of the media and goes back to the join button", async () => {
      await mount();
      await join();
      const connection = media.last();
      await click(buttonByText("Leave the call"));

      expect(sent("DELETE")).toEqual([{ method: "DELETE", path: LEFT_LOUNGE, body: null }]);
      expect(connection.disconnect).toHaveBeenCalled();
      expect(seen.connection).toMatchObject({ channelId: null, status: "idle" });
      expect(seen.voice.participants.me).toBeUndefined();
      expect(buttonByText("Join the call")).toBeTruthy();
    });

    it("leaves when the page goes away, with a request that may finish after it", async () => {
      await mount();
      await join();
      await act(async () => void window.dispatchEvent(new Event("pagehide")));
      expect(sent("DELETE")).toHaveLength(1);
    });

    it("leaves when the workspace is closed", async () => {
      await mount();
      await join();
      const connection = media.last();
      await act(async () => root.render(<div />));
      expect(sent("DELETE")).toHaveLength(1);
      expect(connection.disconnect).toHaveBeenCalled();
    });
  });

  describe("what the server does to the person", () => {
    it("connects to the new room when a moderator moves them, and lets go of the old one", async () => {
      await mount();
      await join();
      const first = media.last();
      joinAnswer.body = { ...joinAnswer.body, token: "tok-2", participant: person("me", "booth") };
      await act(async () => seen.connection.onServerEvent({ type: "voice.moved", userId: "me", channelId: "booth" }));

      expect(sent("POST").map((r) => r.path)).toEqual(["/api/servers/s1/channels/lounge/voice", "/api/servers/s1/channels/booth/voice"]);
      expect(first.disconnect).toHaveBeenCalled();
      expect(media.last()).not.toBe(first);
      expect(media.last().connect).toHaveBeenCalledWith("wss://voice.example.test", "tok-2", ENCRYPTION);
      expect(seen.connection).toMatchObject({ channelId: "booth", status: "connected" });
    });

    it("ignores a move that is about someone else", async () => {
      await mount();
      await join();
      await act(async () => seen.connection.onServerEvent({ type: "voice.moved", userId: "bob", channelId: "booth" }));
      expect(sent("POST")).toHaveLength(1);
    });

    it("lets go of the media when the server says the person is no longer in the room (kicked, timed out)", async () => {
      await mount();
      await join();
      const connection = media.last();
      await act(async () => seen.connection.onServerEvent({ type: "voice.left", userId: "me", channelId: "lounge" }));
      expect(connection.disconnect).toHaveBeenCalled();
      expect(seen.connection).toMatchObject({ channelId: null, status: "idle" });
      // The server already knows: nothing is sent back
      expect(sent("DELETE")).toHaveLength(0);
    });

    it("stays in the call being joined when the end of the person's last connection is told late", async () => {
      await mount();
      const answers = fetch;
      let letIn = () => {};
      const asked = new Promise<void>((resolve) => (letIn = resolve));
      vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
        const answer = await answers(path, init);
        if (init?.method === "POST") await asked;
        return answer;
      });
      await join();
      expect(sent("POST")).toHaveLength(1);
      await act(async () => seen.connection.onServerEvent({ type: "voice.left", userId: "me", channelId: "lounge" }));
      await act(async () => letIn());
      expect(seen.connection).toMatchObject({ channelId: "lounge", status: "connected" });
      // Once in, the same word is about this call
      await act(async () => seen.connection.onServerEvent({ type: "voice.left", userId: "me", channelId: "lounge" }));
      expect(seen.connection).toMatchObject({ channelId: null, status: "idle" });
    });

    it("does not leave for someone else's leaving, or for another room's", async () => {
      await mount();
      await join();
      await act(async () => seen.connection.onServerEvent({ type: "voice.left", userId: "bob", channelId: "lounge" }));
      await act(async () => seen.connection.onServerEvent({ type: "voice.left", userId: "me", channelId: "booth" }));
      expect(seen.connection.status).toBe("connected");
    });

    it("lets go when the room's channel is deleted", async () => {
      await mount();
      await join();
      await act(async () => seen.connection.onServerEvent({ type: "channel.deleted", channel: channels[1] }));
      expect(seen.connection.channelId).toBeNull();
    });

    it("lets go when the same person joined from another window, and does not try again", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      await act(async () => media.last().handlers.onDisconnected("replaced"));
      expect(text()).toContain(dictionary.en.voice.replaced);
      expect(seen.connection.channelId).toBeNull();
      await act(async () => void vi.advanceTimersByTime(120_000));
      expect(sent("POST")).toHaveLength(1);
    });
  });

  describe("a connection that drops", () => {
    it("is joined again with a new token, after a wait", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      const first = media.last();
      joinAnswer.body = { ...joinAnswer.body, token: "tok-2" };

      await act(async () => first.handlers.onDisconnected("dropped"));
      expect(seen.connection.status).toBe("reconnecting");
      expect(sent("POST")).toHaveLength(1);

      await act(async () => void vi.advanceTimersByTime(2_100));
      expect(sent("POST")).toHaveLength(2);
      expect(media.last().connect).toHaveBeenCalledWith("wss://voice.example.test", "tok-2", ENCRYPTION);
      expect(seen.connection.status).toBe("connected");
    });

    it("gives up after a few tries and says the connection was lost", async () => {
      vi.useFakeTimers();
      const failing: VoiceTransportFactory = (handlers) => {
        const transport = media.factory(handlers);
        if (media.made.length > 1) (transport.connect as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("down"));
        return transport;
      };
      await mount({ factory: failing });
      await join();
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      // The place is kept while it is tried again: word of a leave would come back on the stream and end the tries
      await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
      expect(sent("POST")).toHaveLength(2);
      expect(sent("DELETE")).toHaveLength(0);
      expect(seen.connection).toMatchObject({ channelId: "lounge", status: "reconnecting" });
      // Each try waits for the one before it to fail, so the clock moves in steps that let the answers arrive
      for (let step = 0; step < 12; step++) await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));

      expect(text()).toContain(dictionary.en.voice.lost);
      expect(seen.connection.channelId).toBeNull();
      expect(sent("POST").length).toBeGreaterThan(2);
      expect(sent("POST").length).toBeLessThanOrEqual(7);
      expect(sent("DELETE")).toHaveLength(1);
    });

    it("does not try again once the person has left", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      await click(buttonByText("Leave the call"));
      await act(async () => void vi.advanceTimersByTime(300_000));
      expect(sent("POST")).toHaveLength(1);
    });

    /** Taken out by the media server, with a stream that says nothing of it: after the wait the server is asked. */
    async function removedInSilence(answer: typeof joinAnswer) {
      vi.useFakeTimers();
      await mount();
      await join();
      joinAnswer = answer;
      await act(async () => media.last().handlers.onDisconnected("removed"));
      expect(seen.connection.status).toBe("joining");
      await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
      expect(sent("POST")[1].body).toEqual({ deviceId: "phone", voiceE2ee: 1, seat: sent("POST")[0].body!.seat, again: AGAIN("removed") });
    }

    it("is over when the media server took the person out and the server has no place for them any more", async () => {
      await removedInSilence({ status: 409, body: { code: "ended" } });
      await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
      expect(seen.connection).toMatchObject({ channelId: null, status: "idle", problem: { kind: "lost" } });
      expect(sent("POST")).toHaveLength(2);
    });

    it("says why when the stream never did: a timeout with its reason", async () => {
      await removedInSilence({ status: 403, body: { error: "timed_out", until: "2026-12-15T10:00:00.000Z", reason: "Shouting" } });
      expect(seen.connection).toMatchObject({ channelId: null, problem: { kind: "timedOut", reason: "Shouting" } });
    });

    it.each([
      [403, "You are not a member of this server"],
      [404, "Channel not found"],
    ])("says the server's own words when it refuses the return for good (%i), and does not ask again", async (status, error) => {
      await removedInSilence({ status, body: { error } });
      await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
      expect(seen.connection).toMatchObject({ channelId: null, status: "idle", problem: { kind: "failed", message: error } });
      expect(sent("POST")).toHaveLength(2);
    });

    /** The lid is closed: the clock goes on and nothing of the page runs. */
    const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);

    it.each([
      ["hears of the drop when it wakes", async () => media.last().handlers.onDisconnected("dropped")],
      ["was taken out meanwhile", async () => media.last().handlers.onDisconnected("removed")],
      ["whose connection mends itself a while after it wakes", async () => {
        await vi.advanceTimersByTimeAsync(20_000);
        media.last().handlers.onReconnected!();
      }],
    ])("does not open the microphone of a computer that slept for an hour and %s", async (_what, wake) => {
      vi.useFakeTimers();
      await mount();
      await join();
      const before = media.last();
      sleep(3_600_000);
      await act(wake);
      await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
      await act(async () => void (await vi.advanceTimersByTimeAsync(300_000)));
      expect(sent("POST")).toHaveLength(1);
      expect(media.last()).toBe(before);
      expect(seen.connection).toMatchObject({ channelId: null, status: "idle", problem: { kind: "lost" } });
      expect(sent("DELETE")).toHaveLength(1);
      // Pressing join is the person's own choice, and a new call
      await join();
      expect(seen.connection).toMatchObject({ channelId: "lounge", status: "connected", problem: null });
    });

    it("says that the call was lost when a computer that slept hears first that the server took it out", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      sleep(600_000);
      await act(async () => seen.connection.onServerEvent({ type: "voice.left", userId: "me", channelId: "lounge" }));
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
      expect(text()).toContain(dictionary.en.voice.lost);
      expect(sent("POST")).toHaveLength(1);
      expect(sent("DELETE")).toHaveLength(0);
    });

    it("leaves a phone in its call when only the page's timers stood still, and knows a later drop from that gap", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      sleep(600_000);
      await act(async () => void (await vi.advanceTimersByTimeAsync(70_000)));
      expect(seen.connection.status).toBe("connected");
      await act(async () => media.last().handlers.onReconnected!());
      expect(seen.connection.status).toBe("connected");
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
      expect(sent("POST")).toHaveLength(2);
      expect(seen.connection.status).toBe("connected");
    });

    it("does not come back by itself when the computer fell asleep between two tries", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      sleep(600_000);
      await act(async () => void window.dispatchEvent(new Event("online")));
      expect(sent("POST")).toHaveLength(1);
      expect(seen.connection).toMatchObject({ channelId: null, problem: { kind: "lost" } });
    });

    it("counts from the drop and not from the join: an hour's call that drops comes back", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      await act(async () => void (await vi.advanceTimersByTimeAsync(3_600_000)));
      expect(seen.connection.status).toBe("connected");
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
      expect(sent("POST")).toHaveLength(2);
      expect(seen.connection.status).toBe("connected");
    });

    it("goes where the person was moved while nothing reached this device", async () => {
      await removedInSilence({ status: 409, body: { code: "moved", channelId: "booth" } });
      expect(sent("POST")[2]).toEqual({ method: "POST", path: "/api/servers/s1/channels/booth/voice", body: { deviceId: "phone", voiceE2ee: 1, seat: sent("POST")[0].body!.seat, again: AGAIN("moved") } });
      // A server that says it every time is not followed for ever
      await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
      expect(sent("POST").length).toBeLessThanOrEqual(6);
      expect(seen.connection).toMatchObject({ channelId: null, problem: { kind: "lost" } });
    });

    it("makes a new join of every press of the button, and a hurried try uses up none of the few", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      await click(buttonByText("Leave the call"));
      await join();
      expect(sent("POST")[1].body!.seat).not.toBe(sent("POST")[0].body!.seat);
      expect(sent("POST")[1].body).not.toHaveProperty("again");
      joinAnswer = { status: 500, body: { error: "down" } };
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      for (let look = 0; look < 12; look++) await act(async () => void (document.dispatchEvent(new Event("visibilitychange")), await vi.advanceTimersByTimeAsync(10)));
      expect(seen.connection).toMatchObject({ channelId: "lounge", status: "reconnecting" });
      expect(sent("DELETE")).toHaveLength(1);
    });

    it("leaves the call to the person's other device, and takes them out of nothing", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      joinAnswer = { status: 409, body: { code: "elsewhere" } };
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      await act(async () => void (await vi.advanceTimersByTimeAsync(300_000)));
      expect(sent("POST")).toHaveLength(2);
      expect(sent("POST")[1].body).toMatchObject({ seat: sent("POST")[0].body!.seat, again: AGAIN("dropped") });
      expect(sent("DELETE")).toEqual([]);
      expect(seen.connection).toMatchObject({ channelId: null, problem: { kind: "replaced" } });
    });

    it.each([
      ["the network is back", () => window.dispatchEvent(new Event("online"))],
      ["the page is looked at again", () => document.dispatchEvent(new Event("visibilitychange"))],
    ])("tries at once when %s, and only when it waits for a try", async (_when, happen) => {
      vi.useFakeTimers();
      await mount();
      await join();
      await act(async () => void happen());
      expect(sent("POST")).toHaveLength(1);
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      await act(async () => void happen());
      expect(sent("POST")).toHaveLength(2);
      expect(seen.connection.status).toBe("connected");
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
      expect(sent("POST")).toHaveLength(2);
    });

    it("goes to the room the person was moved to when the word of it comes after the end, and stays there", async () => {
      vi.useFakeTimers();
      await mount();
      await join();
      await act(async () => media.last().handlers.onDisconnected("removed"));
      joinAnswer.body = { ...joinAnswer.body, participant: person("me", "booth") };
      await act(async () => seen.connection.onServerEvent({ type: "voice.moved", userId: "me", channelId: "booth" }));
      await act(async () => void vi.advanceTimersByTime(60_000));
      expect(seen.connection).toMatchObject({ channelId: "booth", status: "connected", problem: null });
    });

    it("ignores the end of a connection the person has already replaced", async () => {
      await mount();
      await join();
      const first = media.last();
      joinAnswer.body = { ...joinAnswer.body, participant: person("me", "booth") };
      await act(async () => seen.connection.onServerEvent({ type: "voice.moved", userId: "me", channelId: "booth" }));
      await act(async () => first.handlers.onDisconnected("removed"));
      expect(seen.connection).toMatchObject({ channelId: "booth", status: "connected" });
    });
  });

  describe("the room's list", () => {
    const everyone = [person("alice", "lounge", "OWNER"), person("carla", "lounge", "MODERATOR"), person("bob", "lounge"), person("me", "lounge", "GUEST")];

    const actionsOn = (name: string) => [...container.querySelectorAll(".voice-member")].find((row) => row.querySelector(".voice-member-name")!.textContent!.startsWith(name))!.querySelectorAll(".voice-action, .voice-move");

    it("lists who is in the room, with a mark for each person who cannot be heard", async () => {
      await mount({
        initial: [person("bob", "lounge", "GUEST", { muted: true }), person("carla", "lounge", "MODERATOR", { deafened: true }), person("alice", "lounge", "OWNER", { serverMuted: true }), person("me", "booth")],
      });
      const rows = [...container.querySelectorAll(".voice-member")];
      expect(rows).toHaveLength(3);
      const marks = (name: string) => [...rows.find((r) => r.textContent!.includes(name))!.querySelectorAll(".voice-mark .sr-only")].map((m) => m.textContent);
      expect(marks("Alice")).toEqual(["muted by a moderator"]);
      expect(marks("Carla")).toEqual(["deafened"]);
      expect(container.textContent).toContain("3");
    });

    it("says so when no one is in the room", async () => {
      await mount();
      expect(text()).toContain("Nobody is here yet. Join, and the others see that you are.");
    });

    it("gives an owner mute and move on a moderator and a guest, and nothing on themselves", async () => {
      await mount({ initial: everyone, role: "OWNER" });
      expect(actionsOn("Carla")).toHaveLength(2);
      expect(actionsOn("Bob")).toHaveLength(2);
      expect(actionsOn("Mona")).toHaveLength(0);
      expect(actionsOn("Alice")).toHaveLength(0);
    });

    it("gives a moderator mute and move on a guest only", async () => {
      await mount({ initial: everyone, role: "MODERATOR" });
      expect(actionsOn("Bob")).toHaveLength(2);
      expect(actionsOn("Carla")).toHaveLength(0);
      expect(actionsOn("Alice")).toHaveLength(0);
    });

    it("gives a guest no buttons on anyone", async () => {
      await mount({ initial: everyone, role: "GUEST" });
      expect(container.querySelectorAll(".voice-action, .voice-move")).toHaveLength(0);
    });

    it("mutes a member through the moderation route, addressed by their membership", async () => {
      await mount({ initial: everyone, role: "OWNER" });
      await click(buttonByLabel("Mute Bob"));
      expect(sent("PATCH")).toEqual([{ method: "PATCH", path: "/api/servers/s1/members/member-bob/voice", body: { muted: true } }]);
    });

    it("offers to unmute a member a moderator muted", async () => {
      await mount({ initial: [person("bob", "lounge", "GUEST", { serverMuted: true })], role: "MODERATOR" });
      await click(buttonByLabel("Unmute Bob"));
      expect(sent("PATCH")[0].body).toEqual({ muted: false });
    });

    it("moves a member to the other voice channel and offers no channel but the others", async () => {
      await mount({ initial: everyone, role: "MODERATOR" });
      const select = actionsOn("Bob")[1] as HTMLSelectElement;
      expect([...select.options].map((o) => o.textContent)).toEqual(["Move to...", "booth"]);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "booth");
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(sent("PATCH")).toEqual([{ method: "PATCH", path: "/api/servers/s1/members/member-bob/voice", body: { moveTo: "booth" } }]);
    });

    it("shows the server's refusal in its own words", async () => {
      await mount({ initial: everyone, role: "OWNER" });
      moderationStatus = 403;
      vi.mocked(fetch).mockImplementationOnce(async () => ({ ok: false, status: 403, json: async () => ({ error: "Forbidden: You do not have permission to mute or move this member" }) }) as Response);
      await click(buttonByLabel("Mute Bob"));
      expect(container.querySelector("[role=alert]")!.textContent).toBe("Forbidden: You do not have permission to mute or move this member");
    });

    it("keeps a long name inside its row, with the whole name as its title, and names someone who left as a deleted user", async () => {
      const long = "Aleksandra Wiśniewska-Kowalczyk-Montgomery the Third of Northwind Industries";
      members.push(user("long", long));
      await mount({ initial: [person("long", "lounge"), person("gone", "lounge")] });
      members.pop();
      const names = [...container.querySelectorAll<HTMLElement>(".voice-member-name")];
      expect(names.find((n) => n.title === long)).toBeTruthy();
      expect(names.map((n) => n.textContent)).toContain(dictionary.en.chat.deletedUser);
    });

    it("says every word in Swedish too", async () => {
      await mount({ lang: "sv", initial: [person("bob", "lounge", "GUEST", { muted: true })] });
      expect(text()).toContain("Personer i lounge");
      expect(container.querySelector(".voice-mark .sr-only")!.textContent).toBe("tyst");
      expect(buttonByText("Gå med i samtalet")).toBeTruthy();
    });
  });

  describe("the encryption of a call", () => {
    let device: ReturnType<typeof fakeDevice>;
    const words = dictionary.en.voice;
    const mic = () => media.last().setMicrophone.mock.calls.at(-1)?.[0];
    const start = async (options: Parameters<typeof mount>[0] = {}) => {
      await mount({ encryption: device.source, ...options });
      await click(buttonByText(dictionary[options.lang ?? "en"].voice.join));
    };
    beforeEach(() => {
      device = fakeDevice();
    });

    it("is not a matter of what the page was given: without keys nothing is joined, asked or connected, and the person is told", async () => {
      for (const lang of ["en", "sv"] as const) {
        await mount({ encryption: null, lang });
        await click(buttonByText(dictionary[lang].voice.join));
        expect(requests).toEqual([]);
        expect(media.made).toHaveLength(0);
        expect(seen.connection).toMatchObject({ channelId: null, status: "idle", encrypted: false });
        expect(text()).toContain(dictionary[lang].voice.notEncrypted);
        expect(text()).not.toContain(dictionary[lang].voice.encrypted);
      }
    });

    it("is shown in the room from the moment this device is connected with its key, until it leaves, in both languages", async () => {
      for (const lang of ["en", "sv"] as const) {
        const words = dictionary[lang].voice;
        let connected!: () => void;
        const slow: VoiceTransportFactory = (handlers) => {
          const transport = media.factory(handlers);
          (transport.connect as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise<void>((resolve) => (connected = resolve)));
          return transport;
        };
        await start({ lang, factory: slow });
        expect(text()).not.toContain(words.encrypted);
        await act(async () => connected());
        expect(container.querySelector(".voice-footer")!.textContent).toContain(words.encrypted);
        await click(buttonByText(words.leave));
        expect(text()).not.toContain(words.encrypted);
      }
    });

    it("names the device to the server and is connected with the key it already holds", async () => {
      const order: string[] = [];
      const key = device.source.key;
      device.source.key = (channelId) => (order.push("key"), key(channelId));
      vi.mocked(fetch).mockImplementationOnce(async (path, init) => {
        order.push("join");
        requests.push({ method: init!.method!, path: String(path), body: JSON.parse(String(init!.body)) });
        return { ok: true, status: 200, json: async () => joinAnswer.body } as Response;
      });
      await start();
      expect(order).toEqual(["key", "join"]);
      expect(sent("POST")).toEqual([{ method: "POST", path: "/api/servers/s1/channels/lounge/voice", body: { deviceId: "phone", voiceE2ee: 1, seat: SEAT } }]);
      expect(media.last().connect).toHaveBeenCalledExactlyOnceWith("wss://voice.example.test", "tok-1", { self: { userId: "me", deviceId: "phone" }, key: expect.objectContaining({ epoch: 4 }) });
      expect(mic()).toBe(true);
      expect(seen.connection.held).toBeNull();
      // The microphone is opened after the connection with its key is made
      expect(media.last().connect.mock.invocationCallOrder[0]).toBeLessThan(media.last().setMicrophone.mock.invocationCallOrder[0]);
    });

    it.each([
      ["needsDevice", words.needsDevice],
      ["notInGroup", words.notInGroup],
      ["noKey", words.noKey],
    ] as const)("is not asked of the server while this device cannot be in it (%s), and says why", async (refused, sentence) => {
      device.refused = refused;
      await start();
      expect(requests).toEqual([]);
      expect(media.made).toHaveLength(0);
      expect(device.asked).toEqual([]);
      expect(text()).toContain(sentence);
      expect(seen.connection.status).toBe("idle");
    });

    it("waits for a page that is still finding out, and is given up by a leave meanwhile", async () => {
      let ready!: (entry: Awaited<ReturnType<VoiceKeySource["enter"]>>) => void;
      device.source.enter = () => new Promise((resolve) => (ready = resolve));
      await start();
      expect(seen.connection.status).toBe("joining");
      expect(requests).toEqual([]);
      await act(async () => ready({ self: { userId: "me", deviceId: "phone" } }));
      expect(seen.connection.status).toBe("connected");

      await click(buttonByText("Leave the call"));
      await join();
      await click(buttonByText("Leave the call"));
      await act(async () => ready({ self: { userId: "me", deviceId: "phone" } }));
      expect(sent("POST")).toHaveLength(1);
    });

    it("is not joined without a key", async () => {
      device.offline = true;
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await start();
      // One sentence for the person, the reason for whoever reads the log
      expect(log).toHaveBeenCalledWith("Failed to get the key for the call:", new Error("offline"));
      log.mockRestore();
      expect(requests).toEqual([]);
      expect(text()).toContain(words.noKey);
      expect(device.listeners.size).toBe(0);
    });

    it("says so when the server does not find the device in the group, or the browser cannot encrypt", async () => {
      joinAnswer = { status: 409, body: { error: "This device is not in the server's encrypted group yet", code: "device_not_in_group" } };
      await start();
      expect(text()).toContain(words.notInGroup);
      expect(media.made).toHaveLength(0);
    });

    it.each([
      ["EncryptionUnsupportedError", "cannotEncrypt"],
      ["UnprotectedCallError", "unprotected"],
      ["Error", "connect"],
    ] as const)("says in words why a connection that fails with %s was not made", async (name, sentence) => {
      const failing: VoiceTransportFactory = (handlers) => {
        const transport = media.factory(handlers);
        (transport.connect as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error("no"), { name }));
        return transport;
      };
      await start({ factory: failing });
      expect(text()).toContain(words[sentence]);
      expect(sent("DELETE")).toHaveLength(1);
      expect(device.listeners.size).toBe(0);
    });

    it("gets the new key on each of the triggers, and not for an epoch it has", async () => {
      await start();
      await device.tell({ type: "epoch", groupId: "g1", epoch: 4 });
      expect(media.last().rekey).not.toHaveBeenCalled();
      await device.moveTo(5);
      expect(media.last().rekey).toHaveBeenLastCalledWith(expect.objectContaining({ epoch: 5 }));
      await device.tell({ type: "removal" });
      await device.tell({ type: "changed" });
      expect(media.last().rekey).toHaveBeenCalledTimes(3);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10_000 });
      device.epoch = 6;
      await act(async () => media.last().handlers.onKeyNeeded());
      expect(media.last().rekey).toHaveBeenLastCalledWith(expect.objectContaining({ epoch: 6 }));
      expect(new Set(device.asked)).toEqual(new Set(["lounge"]));
      expect(mic()).toBe(true);
    });

    it.each(["owed_removal", "uncertified_device", "unknown_person"] as const)("closes the microphone while the key is blocked (%s), says why in both languages, and opens it again by itself", async (blocked) => {
      for (const lang of ["en", "sv"] as const) {
        await start({ lang, withDock: true });
        device.blocked = blocked;
        await device.tell({ type: "removal" });
        expect(mic()).toBe(false);
        const sentence = dictionary[lang].voice.held[blocked];
        expect(container.querySelector(".voice-footer")!.textContent).toContain(sentence);
        expect(container.querySelector(".voice-dock-status")!.textContent).toBe(dictionary[lang].voice.micHeld);
        expect(text()).not.toContain(dictionary[lang].voice.encrypted);
        // It is not the browser that refused
        expect(text()).not.toContain(dictionary[lang].voice.microphone);

        device.blocked = undefined;
        await device.moveTo(device.epoch + 1);
        expect(mic()).toBe(true);
        expect(text()).not.toContain(sentence);
        expect(container.querySelector(".voice-dock-status")!.textContent).toBe(dictionary[lang].voice.connected);
        await click(buttonByText(dictionary[lang].voice.leave));
      }
    });

    it("goes on with an open microphone while a revoked device is still in the group, and says so in both languages until it is out", async () => {
      for (const lang of ["en", "sv"] as const) {
        const notice = dictionary[lang].voice.lingering;
        await start({ lang });
        expect(text()).not.toContain(notice);
        device.lingering = true;
        await device.tell({ type: "removal" });
        expect(text()).toContain(notice);
        // The room does not say beside it that only the members have the keys
        expect(text()).not.toContain(dictionary[lang].voice.encrypted);
        expect(text()).toContain(dictionary[lang].voice.encryptedOnly);
        expect(mic()).toBe(true);
        expect(media.last().setMicrophone).not.toHaveBeenCalledWith(false);
        expect(seen.connection.held).toBeNull();

        device.lingering = undefined;
        await device.moveTo(device.epoch + 1);
        expect(text()).not.toContain(notice);
        expect(text()).toContain(dictionary[lang].voice.encrypted);
        await click(buttonByText(dictionary[lang].voice.leave));
      }
    });

    it("names the person whose device nobody vouches for, in the room and in the dock and in both languages, until they are removed", async () => {
      for (const lang of ["en", "sv"] as const) {
        const words = dictionary[lang].voice;
        await start({ lang, withDock: true });
        [device.blocked, device.unvouched] = ["uncertified_device", ["bob"]];
        await device.tell({ type: "changed" });
        expect(mic()).toBe(false);
        expect(words.unvouched("Bob")).toContain("Bob");
        expect(container.querySelector(".voice-footer")!.textContent).toContain(words.unvouched("Bob"));
        expect(container.querySelector<HTMLElement>(".voice-dock-status")!.title).toBe(words.unvouched("Bob"));

        // The owner removes him: the word of it is enough, with no wait
        [device.blocked, device.unvouched, device.epoch] = [undefined, undefined, device.epoch + 1];
        await device.tell({ type: "removal" });
        expect(mic()).toBe(true);
        expect(text()).not.toContain(words.unvouched("Bob"));
        await click(buttonByText(words.leave));
      }
    });

    it("says it without a name when the server names nobody", async () => {
      await start();
      [device.blocked, device.unvouched] = ["uncertified_device", []];
      await device.tell({ type: "changed" });
      expect(text()).toContain(words.held.uncertified_device);
    });

    it("opens the microphone again after a hold that came and went between two draws", async () => {
      vi.useFakeTimers();
      await start();
      const { setMicrophone } = media.last();
      const before = setMicrophone.mock.calls.length;
      const key = device.source.key;
      let tries = 0;
      device.source.key = async (channelId) => {
        if (++tries === 1) throw new Error("offline");
        return key(channelId);
      };
      await act(async () => {
        device.listeners.forEach((listener) => listener({ type: "removal" }));
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(media.last().suspend).toHaveBeenCalled();
      expect(seen.connection.held).toBeNull();
      expect(setMicrophone.mock.calls.slice(before)).toEqual([[true]]);
    });

    it("lets a person in as a listener when the key is blocked from the start", async () => {
      device.blocked = "owed_removal";
      await start();
      expect(seen.connection.status).toBe("connected");
      expect(media.last().setMicrophone).not.toHaveBeenCalledWith(true);
      expect(text()).toContain(words.held.owed_removal);
    });

    it("closes the microphone when a new key cannot be had, and opens it on the next try that goes through", async () => {
      vi.useFakeTimers();
      await start();
      device.offline = true;
      await device.moveTo(5);
      expect(media.last().suspend).toHaveBeenCalled();
      expect(mic()).toBe(false);
      expect(text()).toContain(words.held.no_key);
      device.offline = false;
      await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
      expect(media.last().rekey).toHaveBeenLastCalledWith(expect.objectContaining({ epoch: 5 }));
      expect(mic()).toBe(true);
      expect(text()).not.toContain(words.held.no_key);
    });

    it("leaves a microphone the person muted closed when the hold ends, and does not explain it to them", async () => {
      await start();
      await click(buttonByText("Mute"));
      device.blocked = "owed_removal";
      await device.tell({ type: "removal" });
      expect(text()).not.toContain(words.held.owed_removal);
      device.blocked = undefined;
      await device.moveTo(5);
      expect(mic()).toBe(false);
    });

    it("shows who this device hears, and tells the server nothing of it", async () => {
      await start({ initial: [person("bob", "lounge")] });
      await act(async () => {
        media.last().handlers.onHeard("bob", true);
        media.last().handlers.onHeard("me", true);
      });
      expect([...container.querySelectorAll(".voice-member.is-speaking")].map((row) => row.querySelector(".voice-member-name")!.textContent)).toEqual(["Bob", "Mona (you)"]);
      await act(async () => media.last().handlers.onHeard("me", false));
      expect(container.querySelectorAll(".voice-member.is-speaking")).toHaveLength(1);
      expect(sent("PATCH")).toEqual([]);

      // Whoever was speaking is not heard any more once this device has left
      await click(buttonByText("Leave the call"));
      expect(container.querySelector(".voice-member.is-speaking")).toBeNull();
      expect(sent("PATCH")).toEqual([]);
    });

    it("shows somebody who is connected and not on the list, and not somebody who is only a moment ahead of it", async () => {
      vi.useFakeTimers();
      await start({ initial: [person("bob", "lounge")] });
      await act(async () => media.last().handlers.onPresent(["bob", "carla", "stranger"]));
      expect(text()).not.toContain("without being on the list");
      await act(async () => seen.dispatch({ type: "voice.joined", participant: person("carla", "lounge") }));
      await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
      expect(text()).toContain(words.unlisted(words.unknownPerson));
      expect(text()).not.toContain(words.unlisted("Carla"));
      await act(async () => media.last().handlers.onPresent(["bob", "carla"]));
      expect(text()).not.toContain("without being on the list");
    });

    it("names a member who listens without being on the list", async () => {
      vi.useFakeTimers();
      await start({ lang: "sv" });
      await act(async () => media.last().handlers.onPresent(["bob"]));
      await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
      expect(text()).toContain(dictionary.sv.voice.unlisted("Bob"));
    });

    it("warns of them in the dock too, for a person who is reading another channel", async () => {
      vi.useFakeTimers();
      for (const lang of ["en", "sv"] as const) {
        const warning = dictionary[lang].voice.unlisted("Bob");
        await start({ lang, withDock: true });
        await act(async () => media.last().handlers.onPresent(["bob"]));
        expect(container.querySelector(".voice-dock-note")).toBeNull();
        await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
        expect(container.querySelector(".voice-dock-note")!.textContent).toBe(warning);
        await act(async () => media.last().handlers.onPresent([]));
        expect(container.querySelector(".voice-dock-note")).toBeNull();
        await click(buttonByText(dictionary[lang].voice.leave));
      }
    });

    it("ends the call, and tries nothing again, when its sound is not protected", async () => {
      vi.useFakeTimers();
      await start();
      await act(async () => media.last().handlers.onDisconnected("unprotected"));
      expect(text()).toContain(words.unprotected);
      expect(seen.connection.channelId).toBeNull();
      expect(sent("DELETE")).toHaveLength(1);
      expect(device.listeners.size).toBe(0);
      await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
      expect(sent("POST")).toHaveLength(1);
    });

    it("takes a new key for the room a moderator moves the person to, and follows no key of the one before", async () => {
      await start();
      const first = media.last();
      joinAnswer.body = { ...joinAnswer.body, participant: person("me", "booth") };
      await act(async () => seen.connection.onServerEvent({ type: "voice.moved", userId: "me", channelId: "booth" }));
      expect(device.asked).toEqual(["lounge", "booth"]);
      expect(device.listeners.size).toBe(1);
      await device.moveTo(5);
      expect(first.rekey).not.toHaveBeenCalled();
      expect(media.last().rekey).toHaveBeenCalledTimes(1);
    });

    it("tries again after a drop while its key or its place in the group is still to come", async () => {
      vi.useFakeTimers();
      await start();
      device.refused = "notInGroup";
      await act(async () => media.last().handlers.onDisconnected("dropped"));
      await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
      expect(seen.connection.status).toBe("reconnecting");
      device.refused = undefined;
      await act(async () => void (await vi.advanceTimersByTimeAsync(4_100)));
      expect(seen.connection.status).toBe("connected");
    });

    it("is not made in a private channel, so none is offered to move somebody to", async () => {
      channels.push({ ...channel("vault", "vault", "VOICE", 9), isPrivate: true });
      const rooms = () => [...container.querySelectorAll<HTMLOptionElement>(".voice-move option")].map((option) => option.textContent);
      await mount({ role: "OWNER", initial: [person("bob", "lounge")] });
      expect(rooms()).toContain("booth");
      expect(rooms()).not.toContain("vault");
      channels.pop();
    });
  });

  describe("the dock", () => {
    it("shows the room the person is in with the same buttons, and leaving from it works", async () => {
      await mount({ withDock: true });
      expect(container.querySelector(".voice-dock")).toBeNull();
      await join();
      const dock = container.querySelector(".voice-dock")!;
      expect(dock.textContent).toContain("lounge");
      await click(dock.querySelector<HTMLButtonElement>('button[aria-label="Mute"]'));
      expect(sent("PATCH")[0].body).toEqual({ muted: true });
      await click(dock.querySelector<HTMLButtonElement>('button[aria-label="Leave the call"]'));
      expect(container.querySelector(".voice-dock")).toBeNull();
    });
  });
});

describe("the channel list with voice channels", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  const voice = voiceFromList([person("bob", "lounge"), person("carla", "lounge", "MODERATOR", { muted: true }), person("me", "lounge")]);
  const speaking = applyVoiceEvent(voice, { type: "voice.heard", channelId: "lounge", userId: "bob", speaking: true });

  async function mount(props: { voiceAvailable?: boolean; state?: VoiceState; isOwner?: boolean } = {}) {
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
            <ChannelList
              serverId="s1"
              channels={channels}
              activeId="text"
              isOwner={props.isOwner ?? true}
              onChange={vi.fn()}
              voice={props.state ?? voice}
              members={members}
              currentUserId="me"
              voiceAvailable={props.voiceAvailable ?? true}
            />
        </I18nProvider>,
      ),
    );
  }

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ channel: channel("c9", "chat-room", "VOICE", 3) }) }));
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const item = (name: string) => [...container.querySelectorAll("li.channel-item")].find((li) => li.querySelector(".channel-name")?.textContent === name)!;

  it("marks a voice channel with a speaker and a written kind, and a text channel with a #", async () => {
    await mount();
    expect(item("lounge").classList.contains("is-voice")).toBe(true);
    expect(item("lounge").querySelector(".channel-voice-icon svg")).toBeTruthy();
    expect(item("lounge").querySelector(".channel-link .sr-only")!.textContent).toBe(", Voice");
    expect(item("general").querySelector(".channel-hash")!.textContent).toBe("#");
    expect(item("general").classList.contains("is-voice")).toBe(false);
  });

  it("lists the people in a voice channel under it, in the order they came in, and nobody under an empty one or a text channel", async () => {
    await mount();
    const names = [...item("lounge").querySelectorAll(".voice-member-name")].map((n) => n.textContent);
    expect(names).toEqual(["Bob", "Carla", "Mona (you)"]);
    expect(item("booth").querySelector(".voice-roster")).toBeNull();
    expect(item("general").querySelector(".voice-roster")).toBeNull();
  });

  it("rings the person who is speaking and marks the one who is muted", async () => {
    await mount({ state: speaking });
    const rows = [...item("lounge").querySelectorAll(".voice-member")];
    expect(rows[0].classList.contains("is-speaking")).toBe(true);
    expect(rows[1].classList.contains("is-speaking")).toBe(false);
    expect(rows[1].querySelector(".voice-mark .sr-only")!.textContent).toBe("muted");
  });

  it("still opens a voice channel like any other: it is a link to its own address", async () => {
    await mount();
    expect(item("lounge").querySelector<HTMLAnchorElement>("a[data-channel-link]")!.getAttribute("href")).toMatch(/servers\/s1\/lounge$/);
  });

  it("offers the owner the kind of a new channel only when voice is set up", async () => {
    await mount({ voiceAvailable: false });
    await act(async () => void container.querySelector<HTMLButtonElement>('button[aria-label="Add a channel"]')!.click());
    expect(container.querySelector(".channel-kind")).toBeNull();
  });

  it("makes a voice channel when the owner picks Voice", async () => {
    await mount();
    await act(async () => void container.querySelector<HTMLButtonElement>('button[aria-label="Add a channel"]')!.click());
    const options = [...container.querySelectorAll<HTMLInputElement>('.channel-kind input[type="radio"]')];
    expect(options.map((o) => o.value)).toEqual(["TEXT", "VOICE"]);
    expect(options[0].checked).toBe(true);

    await act(async () => void options[1].click());
    const field = container.querySelector<HTMLInputElement>("#new-channel-name")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Chat Room");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void container.querySelector("form.channel-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ name: "chat-room", kind: "VOICE" });
  });
});
