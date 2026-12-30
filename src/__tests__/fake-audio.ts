// A browser's Web Audio as far as levels.ts asks for it: a source and an analyser per track, whose samples are as loud as the test
// says the track is, and what has been let go of.
import { vi } from "vitest";

export interface FakeAudio {
  /** The amplitude each track has now, by track; one that is not in it is silent. */
  loudness: Map<unknown, number>;
  contexts: FakeContext[];
  /** The tracks an analyser is still connected to. */
  measured: () => unknown[];
}

interface FakeContext {
  state: "running" | "closed";
  resumed: number;
  close: () => Promise<void>;
}

export function stubAudio(): FakeAudio {
  const loudness = new Map<unknown, number>();
  const contexts: FakeContext[] = [];
  const nodes: { track: unknown; source: boolean; analyser: boolean }[] = [];

  class Context implements FakeContext {
    state: "running" | "closed" = "running";
    resumed = 0;
    constructor() {
      contexts.push(this);
    }
    createMediaStreamSource(stream: { tracks: unknown[] }) {
      const node = { track: stream.tracks[0], source: true, analyser: true };
      nodes.push(node);
      return {
        connect: (analyser: { listens: typeof node }) => void (analyser.listens = node),
        disconnect: () => void (node.source = false),
      };
    }
    createAnalyser() {
      return {
        fftSize: 0,
        listens: undefined as (typeof nodes)[number] | undefined,
        getFloatTimeDomainData(samples: Float32Array) {
          const amplitude = loudness.get(this.listens?.track) ?? 0;
          for (let i = 0; i < samples.length; i++) samples[i] = i % 2 ? amplitude : -amplitude;
        },
        disconnect() {
          if (this.listens) this.listens.analyser = false;
        },
      };
    }
    async resume() {
      this.resumed += 1;
    }
    async close() {
      this.state = "closed";
    }
  }
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal(
    "MediaStream",
    class {
      constructor(readonly tracks: unknown[] = []) {}
    },
  );
  return { loudness, contexts, measured: () => nodes.filter((n) => n.source || n.analyser).map((n) => n.track) };
}

export const audioTrack = (name: string) => ({ kind: "audio", id: name }) as unknown as MediaStreamTrack;
