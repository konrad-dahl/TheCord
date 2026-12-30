/**
 * Who is speaking in an encrypted call, measured on this device from the sound itself: the person's own microphone before it is
 * encrypted, and each other person's after it is decrypted. The media server can measure neither, and what is measured is told to
 * nobody, since when somebody speaks says something about what they say.
 *
 * A level is no event, so while there is a track to listen to this looks at each of them twenty times a second.
 */

const SAMPLE_EVERY_MS = 50;
/** The root mean square of the samples from which a sound counts as speech: about -36 dB of full scale. */
export const LOUD = 0.015;
/** A sound has to be loud for this many looks in a row, so a click is no speech. */
export const LOUD_LOOKS = 2;
/** The pause after which somebody has stopped: longer than the ones between words. */
export const QUIET_AFTER_MS = 500;

interface Watched {
  track: MediaStreamTrack;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  loudLooks: number;
  loudAt: number;
  speaking: boolean;
}

export interface SpeakingMeter {
  /** Measure this person's sound from this track, in the place of the one before. */
  watch(userId: string, track: MediaStreamTrack): void;
  /** Stop measuring the person; with a track, only if that is the one being measured. Somebody who was speaking stops. */
  unwatch(userId: string, track?: MediaStreamTrack): void;
  /** Start again after the browser held the sound back; it has to be called from the person's tap. */
  resume(): void;
  /** Let go of everything. Nothing is said after it. */
  close(): void;
}

/** A browser that cannot measure sound shows nobody as speaking, and the call goes on. */
export function createSpeakingMeter(onSpeaking: (userId: string, speaking: boolean) => void): SpeakingMeter {
  const watched = new Map<string, Watched>();
  let context: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  const look = () => {
    const now = Date.now();
    for (const [userId, w] of watched) {
      w.analyser.getFloatTimeDomainData(w.samples);
      let sum = 0;
      for (const sample of w.samples) sum += sample * sample;
      if (Math.sqrt(sum / w.samples.length) >= LOUD) {
        w.loudAt = now;
        w.loudLooks += 1;
        if (!w.speaking && w.loudLooks >= LOUD_LOOKS) {
          w.speaking = true;
          onSpeaking(userId, true);
        }
      } else {
        w.loudLooks = 0;
        if (w.speaking && now - w.loudAt >= QUIET_AFTER_MS) {
          w.speaking = false;
          onSpeaking(userId, false);
        }
      }
    }
  };

  const drop = (userId: string): boolean => {
    const w = watched.get(userId);
    if (!w) return false;
    watched.delete(userId);
    w.source.disconnect();
    w.analyser.disconnect();
    if (watched.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
    return w.speaking;
  };

  const resume = () => void context?.resume().catch(() => {});

  return {
    watch(userId, track) {
      if (watched.get(userId)?.track === track) return;
      if (drop(userId)) onSpeaking(userId, false);
      try {
        if (!context) {
          // One for the whole call: a phone allows a page only a few
          context = new AudioContext();
          resume();
        }
        const source = context.createMediaStreamSource(new MediaStream([track]));
        const analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        watched.set(userId, { track, source, analyser, samples: new Float32Array(analyser.fftSize), loudLooks: 0, loudAt: 0, speaking: false });
      } catch (error) {
        console.error("Failed to measure who is speaking:", error);
        return;
      }
      timer ??= setInterval(look, SAMPLE_EVERY_MS);
    },
    unwatch(userId, track) {
      if (track && watched.get(userId)?.track !== track) return;
      if (drop(userId)) onSpeaking(userId, false);
    },
    resume,
    close() {
      for (const userId of [...watched.keys()]) drop(userId);
      void context?.close().catch(() => {});
      context = null;
    },
  };
}
