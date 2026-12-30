// @vitest-environment node
// Who is speaking in an encrypted call, measured on this device (lib/voice/levels.ts): the threshold, the hold over the pauses
// between words, and that nothing is left running. Web Audio is a stand-in whose tracks are as loud as the test says.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { audioTrack, stubAudio, type FakeAudio } from "./fake-audio";
import { createSpeakingMeter, LOUD, QUIET_AFTER_MS, type SpeakingMeter } from "@/lib/voice/levels";

const mic = audioTrack("mic");
const bob = audioTrack("bob");
let audio: FakeAudio;
let said: [string, boolean][];
let meter: SpeakingMeter;
let asked: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  audio = stubAudio();
  asked = vi.fn();
  vi.stubGlobal("fetch", asked);
  said = [];
  meter = createSpeakingMeter((userId, speaking) => said.push([userId, speaking]));
});
afterEach(() => {
  meter.close();
  // Neither the server nor anybody else is told
  expect(asked).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const loud = (track: MediaStreamTrack, amplitude: number) => audio.loudness.set(track, amplitude);
const pass = (ms: number) => vi.advanceTimersByTime(ms);

describe("who is speaking", () => {
  it("is somebody whose sound is loud enough, and no longer once it has been quiet for a while", () => {
    meter.watch("bob", bob);
    pass(1_000);
    loud(bob, LOUD * 0.9);
    pass(1_000);
    expect(said).toEqual([]);
    loud(bob, LOUD * 1.1);
    pass(200);
    expect(said).toEqual([["bob", true]]);
    loud(bob, 0);
    pass(QUIET_AFTER_MS - 100);
    expect(said).toHaveLength(1);
    pass(200);
    expect(said).toEqual([["bob", true], ["bob", false]]);
  });

  it("goes on through the pauses between words", () => {
    meter.watch("bob", bob);
    for (let word = 0; word < 5; word++) {
      loud(bob, 0.2);
      pass(300);
      loud(bob, 0);
      pass(QUIET_AFTER_MS - 100);
    }
    expect(said).toEqual([["bob", true]]);
  });

  it("is nobody for a click", () => {
    meter.watch("bob", bob);
    loud(bob, 0.9);
    pass(50);
    loud(bob, 0);
    pass(1_000);
    expect(said).toEqual([]);
  });

  it("is measured for each person by themselves, in one audio context", () => {
    meter.watch("me", mic);
    meter.watch("bob", bob);
    loud(mic, 0.2);
    pass(200);
    loud(bob, 0.2);
    pass(200);
    expect(said).toEqual([["me", true], ["bob", true]]);
    expect(audio.contexts).toHaveLength(1);
  });
});

describe("what is let go of", () => {
  it("is a track that is not watched any more, whose person stops speaking", () => {
    meter.watch("bob", bob);
    loud(bob, 0.2);
    pass(200);
    meter.unwatch("bob");
    expect(said).toEqual([["bob", true], ["bob", false]]);
    expect(audio.measured()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    meter.unwatch("bob");
    expect(said).toHaveLength(2);
  });

  it("is the track before when a person's changes, and the new one stays when the old one's end is heard late", () => {
    const next = audioTrack("next");
    meter.watch("bob", bob);
    meter.watch("bob", next);
    expect(audio.measured()).toEqual([next]);
    meter.unwatch("bob", bob);
    expect(audio.measured()).toEqual([next]);
    meter.watch("bob", next);
    expect(audio.measured()).toEqual([next]);
  });

  it("is everything when the call ends, and nothing is said of it", () => {
    meter.watch("me", mic);
    meter.watch("bob", bob);
    loud(bob, 0.2);
    pass(200);
    meter.close();
    pass(5_000);
    expect(said).toEqual([["bob", true]]);
    expect(audio.measured()).toEqual([]);
    expect(audio.contexts[0].state).toBe("closed");
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("asks the browser to start again on the person's tap", () => {
  meter.watch("bob", bob);
  const before = audio.contexts[0].resumed;
  meter.resume();
  expect(audio.contexts[0].resumed).toBe(before + 1);
});

it("shows nobody as speaking in a browser that cannot measure, and fails nothing", () => {
  vi.stubGlobal("AudioContext", undefined);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() => meter.watch("bob", bob)).not.toThrow();
  expect(logged).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  meter.unwatch("bob");
});
