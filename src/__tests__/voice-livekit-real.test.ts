// The binding in livekit-transport.ts is tested against a stand-in for the media client (voice-livekit-transport.test.ts).
// This file holds the stand-in to the real library: every name the binding uses is there, the options it builds a room with
// are accepted, and the library's reasons for a disconnect read the way dropReason expects. A library that is raised and
// renames one of them fails here, and not in a browser.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as kit from "livekit-client";
import { createLiveKitTransport, dropReason } from "@/lib/voice/livekit-transport";

describe("the real media client the binding is made for", () => {
  it("has the events, the track kind and the checks the binding uses", () => {
    expect(kit.RoomEvent.TrackSubscribed).toBeTypeOf("string");
    expect(kit.RoomEvent.TrackUnsubscribed).toBeTypeOf("string");
    expect(kit.RoomEvent.AudioPlaybackStatusChanged).toBeTypeOf("string");
    expect(kit.RoomEvent.Disconnected).toBeTypeOf("string");
    expect(kit.Track.Kind.Audio).toBe("audio");
    expect(kit.isBrowserSupported).toBeTypeOf("function");
  });

  it("makes a room of the options the binding gives it, with what the binding calls on it", () => {
    const room = new kit.Room({
      adaptiveStream: false,
      dynacast: false,
      audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      publishDefaults: { stopMicTrackOnMute: true, dtx: false },
    });
    expect(room.connect).toBeTypeOf("function");
    expect(room.disconnect).toBeTypeOf("function");
    expect(room.startAudio).toBeTypeOf("function");
    expect(room.canPlaybackAudio).toBeTypeOf("boolean");
    expect(room.removeAllListeners).toBeTypeOf("function");
    expect(room.localParticipant.setMicrophoneEnabled).toBeTypeOf("function");
    expect(room.localParticipant.removeAllListeners).toBeTypeOf("function");
    // The room is held to the options it was given
    expect(room.options.adaptiveStream).toBe(false);
    expect(room.options.dynacast).toBe(false);
    expect(room.options.publishDefaults.stopMicTrackOnMute).toBe(true);
    expect(room.options.audioCaptureDefaults).toMatchObject({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  });

  it("gives a person who is not connected no sound to play and nothing to leave", async () => {
    const room = new kit.Room();
    await expect(room.disconnect()).resolves.toBeUndefined();
  });

  it("names its reasons the way dropReason reads them", () => {
    expect(dropReason(kit, kit.DisconnectReason.DUPLICATE_IDENTITY)).toBe("replaced");
    expect(dropReason(kit, kit.DisconnectReason.PARTICIPANT_REMOVED)).toBe("removed");
    expect(dropReason(kit, kit.DisconnectReason.ROOM_DELETED)).toBe("removed");
    expect(dropReason(kit, kit.DisconnectReason.CLIENT_INITIATED)).toBe("dropped");
    expect(dropReason(kit, kit.DisconnectReason.JOIN_FAILURE)).toBe("dropped");
  });
});

// An encrypted call needs more of the library than it offers: patches/livekit-client@2.26.3.patch. pnpm applies it at install,
// and these fail when an install, or a raised version, is without any part of it.
describe("the patch on the installed media client", () => {
  const root = path.resolve(__dirname, "../..");
  const patch = readFileSync(path.join(root, "patches/livekit-client@2.26.3.patch"), "utf8");

  /** Each hunk of the patch: its file, what the file must read after it, and what it adds. */
  const hunks = patch.split(/^diff --git /m).slice(1).flatMap((section) => {
    const file = /^\+\+\+ b\/(.+)$/m.exec(section)![1];
    return section.split(/^@@.*$\n/m).slice(1).map((body) => {
      const lines = body.split("\n").filter((line) => line.startsWith(" ") || line.startsWith("+"));
      return { file, after: lines.map((line) => line.slice(1)).join("\n"), added: lines.filter((line) => line.startsWith("+")).join("\n") };
    });
  });

  it("is the whole of it: eight changes in the frame cryptor's worker, nine in the client", () => {
    const expected: [string, RegExp][] = [
      ["dist/livekit-client.e2ee.worker.mjs", /a frame is never sent unencrypted/],
      ["dist/livekit-client.e2ee.worker.mjs", /a frame the server calls unencrypted is dropped/],
      ["dist/livekit-client.e2ee.worker.mjs", /a frame without one is not sent/],
      ["dist/livekit-client.e2ee.worker.mjs", /wasHeard\(this\.participantIdentity, nonce\)/],
      ["dist/livekit-client.e2ee.worker.mjs", /function wasHeard\(/],
      ["dist/livekit-client.e2ee.worker.mjs", /isVideoFrame\(encodedFrame\) \? body : fillSound\(body\)/],
      ["dist/livekit-client.e2ee.worker.mjs", /decodedFrame\.data = emptySound\(/],
      ["dist/livekit-client.e2ee.worker.mjs", /function fillSound\(/],
      ["dist/livekit-client.esm.mjs", /sealAudioSdp\(sdpParsed, true\)/],
      ["dist/livekit-client.esm.mjs", /sealAudioSdp\(sdpParsed, false\)/],
      ["dist/livekit-client.esm.mjs", /function sealAudioSdp\(/],
      ["dist/livekit-client.esm.mjs", /publisher\.sealAudio = /],
      ["dist/livekit-client.esm.mjs", /so an encrypted call ends/],
      ["dist/livekit-client.esm.mjs", /function reportUnprotected\(/],
      ["dist/livekit-client.esm.mjs", /the server does not open a microphone/],
      ["dist/livekit-client.esm.mjs", /nothing encrypts what the microphone sends/],
      ["dist/livekit-client.esm.mjs", /What fails leaves the sender unmarked/],
    ];
    expect(expected).toHaveLength(17);
    for (const [file, mark] of expected) {
      expect(hunks.some((hunk) => hunk.file === file && mark.test(hunk.added)), `${file} ${mark}`).toBe(true);
    }
  });

  it("is in the installed files, every hunk", () => {
    expect(hunks.length).toBeGreaterThanOrEqual(12);
    for (const [index, hunk] of hunks.entries()) {
      const installed = readFileSync(path.join(root, "node_modules/livekit-client", hunk.file), "utf8");
      expect(installed.includes(hunk.after), `hunk ${index + 1}, in ${hunk.file}`).toBe(true);
    }
  });
});

// The publisher's SDP, through the installed library's own engine and transport, with a peer connection that only records
describe("what an encrypted call asks of the sound on the wire", () => {
  const sdp = (lines: string[]) => [...lines, ""].join("\r\n");
  const session = ["v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0"];
  const audio = (direction: string, fmtp: string) => [
    "m=audio 9 UDP/TLS/RTP/SAVPF 111 0",
    "c=IN IP4 0.0.0.0",
    "a=mid:0",
    "a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level",
    "a=extmap:4 urn:ietf:params:rtp-hdrext:sdes:mid",
    `a=${direction}`,
    "a=rtpmap:111 opus/48000/2",
    `a=fmtp:111 ${fmtp}`,
    "a=rtpmap:0 PCMU/8000",
  ];
  const offer = sdp([...session, ...audio("sendonly", "minptime=10;useinbandfec=1")]);
  const answer = sdp([...session, ...audio("recvonly", "minptime=10;useinbandfec=1;usedtx=1")]);

  class RecordingPeerConnection {
    static local: string[] = [];
    static remote: string[] = [];
    signalingState = "stable";
    remoteDescription = null;
    async createOffer() {
      return { type: "offer", sdp: offer };
    }
    async setLocalDescription(description: { sdp: string }) {
      RecordingPeerConnection.local.push(description.sdp);
      this.signalingState = "have-local-offer";
    }
    async setRemoteDescription(description: { sdp: string }) {
      RecordingPeerConnection.remote.push(description.sdp);
      this.signalingState = "stable";
    }
    getTransceivers() {
      return [];
    }
    getSenders() {
      return [];
    }
    close() {}
  }

  async function negotiate(e2eeEnabled: boolean) {
    RecordingPeerConnection.local = [];
    RecordingPeerConnection.remote = [];
    // What these reach into is private to the library, which is why the types are set aside
    const engine = (new kit.Room() as unknown as { engine: Engine }).engine;
    engine.signalOpts = { e2eeEnabled };
    await engine.configure();
    const publisher = engine.pcManager.publisher;
    publisher.onOffer = () => {};
    // The first offer travels with the join and is applied when its answer comes; a later one is applied at once
    await publisher.createInitialOffer();
    await publisher.setRemoteDescription({ type: "answer", sdp: answer }, 1);
    await publisher.createAndSendOffer();
    await publisher.setRemoteDescription({ type: "answer", sdp: answer }, 2);
    return { local: RecordingPeerConnection.local, remote: RecordingPeerConnection.remote };
  }

  interface Engine {
    signalOpts: { e2eeEnabled: boolean };
    configure(): Promise<void>;
    pcManager: {
      publisher: {
        onOffer: () => void;
        createInitialOffer(): Promise<unknown>;
        createAndSendOffer(): Promise<void>;
        setRemoteDescription(description: { type: string; sdp: string }, offerId: number): Promise<boolean>;
      };
    };
  }

  beforeEach(() => vi.stubGlobal("RTCPeerConnection", RecordingPeerConnection));
  afterEach(() => vi.unstubAllGlobals());

  it("offers no audio level and takes an answer that holds Opus to one rate without silences", async () => {
    const { local, remote } = await negotiate(true);
    expect([local.length, remote.length]).toEqual([2, 2]);
    for (const description of [...local, ...remote]) {
      expect(description).not.toContain("ssrc-audio-level");
      expect(description).toContain("urn:ietf:params:rtp-hdrext:sdes:mid");
    }
    for (const description of remote) {
      const config = /a=fmtp:111 (.*)/.exec(description)![1].split(";");
      expect(config).toContain("cbr=1");
      expect(config).toContain("usedtx=0");
      expect(config).not.toContain("usedtx=1");
      expect(config).toContain("useinbandfec=1");
    }
  });

  /** A browser that takes its own descriptions and no edited one, or one that is asked at the wrong moment. */
  async function refusing(e2eeEnabled: boolean, name = "InvalidModificationError") {
    const refusal = () => {
      throw new DOMException("no", name);
    };
    const local: string[] = [];
    const remote: string[] = [];
    vi.stubGlobal(
      "RTCPeerConnection",
      class extends RecordingPeerConnection {
        async setLocalDescription(description: { sdp: string }) {
          if (description.sdp !== offer) refusal();
          local.push(description.sdp);
          this.signalingState = "have-local-offer";
        }
        async setRemoteDescription(description: { sdp: string }) {
          if (description.sdp !== answer) refusal();
          remote.push(description.sdp);
          this.signalingState = "stable";
        }
      },
    );
    const engine = (new kit.Room() as unknown as { engine: Engine & { e2eeManager: unknown } }).engine;
    const reported = vi.fn();
    engine.e2eeManager = { emit: (_event: string, error: Error) => reported(error.name) };
    engine.signalOpts = { e2eeEnabled };
    await engine.configure();
    const publisher = engine.pcManager.publisher;
    const sent = vi.fn();
    publisher.onOffer = sent;
    const outcome = await publisher.createAndSendOffer().then(() => "went on", () => "stopped");
    return { outcome, reported, sent, local, remote, publisher };
  }

  it("ends an encrypted call in a browser that refuses the edited description, and never falls back to its own", async () => {
    const { outcome, reported, sent, local, publisher } = await refusing(true);
    expect(outcome).toBe("stopped");
    expect(reported).toHaveBeenCalledExactlyOnceWith("UnprotectedCallError");
    expect(sent).not.toHaveBeenCalled();
    expect(local).toEqual([]);
    // The answer to an offer is held to the same
    await expect(publisher.setRemoteDescription({ type: "answer", sdp: answer }, 1)).rejects.toThrow();
    expect(reported).toHaveBeenCalledTimes(2);
  });

  it("negotiates again, still without falling back, when the description only came at the wrong moment", async () => {
    const { outcome, reported, local } = await refusing(true, "InvalidStateError");
    expect(outcome).toBe("stopped");
    expect(reported).not.toHaveBeenCalled();
    expect(local).toEqual([]);
  });

  it("falls back as the library does when the call is not encrypted", async () => {
    const { outcome, reported, local } = await refusing(false);
    expect(outcome).toBe("went on");
    expect(local).toEqual([offer]);
    expect(reported).not.toHaveBeenCalled();
  });

  it("changes neither when the call is not encrypted", async () => {
    const { local, remote } = await negotiate(false);
    expect([local.length, remote.length]).toEqual([2, 2]);
    for (const description of [...local, ...remote]) {
      expect(description).toContain("a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level");
      expect(description).not.toContain("cbr=1");
    }
    for (const description of remote) expect(description).toContain("a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1");
  });
});

describe("a browser that cannot encrypt frames", () => {
  it("is what the library calls this one, and the binding refuses to connect in it with encryption", async () => {
    expect(kit.isE2EESupported()).toBe(false);
    // Calls as such work here, as far as the library looks: the refusal is about the encryption alone
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36");
    vi.stubGlobal("RTCPeerConnection", class {
      addTransceiver() {}
    });
    const made = vi.fn();
    vi.stubGlobal("Worker", made);
    const transport = createLiveKitTransport({ onHeard: vi.fn(), onPresent: vi.fn(), onKeyNeeded: vi.fn(), onDisconnected: vi.fn() });
    const key = { groupId: "g1", epoch: 1, key: {} as CryptoKey, devices: [] };
    await expect(transport.connect("wss://voice.example.test", "tok", { self: { userId: "alice", deviceId: "phone" }, key })).rejects.toThrow(
      "cannot make encrypted calls",
    );
    expect(made).not.toHaveBeenCalled();
    await transport.disconnect();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
