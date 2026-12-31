import type { AudioCaptureOptions } from "livekit-client";

/**
 * How this device takes up the person's voice in a call: which microphone, and what the browser does to its sound. The choice is
 * the browser's own (a headset at one desk says nothing of the phone), so it is kept there under `sound-settings` and sent nowhere.
 */

/** The switches, in the order they are shown. Each is the browser's own processing of the microphone. */
export const SOUND_SWITCHES = ["echoCancellation", "noiseSuppression", "autoGainControl"] as const;
export type SoundSwitch = (typeof SOUND_SWITCHES)[number];

export interface CaptureChoice extends Record<SoundSwitch, boolean> {
  /** Null is the browser's default. The name is kept beside the id, to say which one is missing when it is unplugged. */
  microphone: { id: string; label: string } | null;
}

export const DEFAULT_CAPTURE: CaptureChoice = { microphone: null, echoCancellation: true, noiseSuppression: true, autoGainControl: true };

/**
 * What the browser is asked for. The microphone is a demand (`exact`), since Chromium passes over a wish and gives its default; whoever
 * asks takes the default when it is refused as `isMissing` says. One channel, since the browser may take both of a stereo input when its processing is off, and a
 * microphone on one of them is then heard in one ear.
 */
export function constraintsFor(choice: CaptureChoice): AudioCaptureOptions {
  return {
    deviceId: choice.microphone ? { exact: choice.microphone.id } : { ideal: "default" },
    channelCount: { ideal: 1 },
    echoCancellation: choice.echoCancellation,
    noiseSuppression: choice.noiseSuppression,
    // The media client asks for this one by itself, and a browser that has it lets it decide over the one above
    voiceIsolation: choice.noiseSuppression,
    autoGainControl: choice.autoGainControl,
  };
}

/** Whether the browser refused a microphone because it is not there: unplugged, or under another id since the browser was cleared. */
export const isMissing = (error: unknown) => ["OverconstrainedError", "NotFoundError"].includes((error as Error | null)?.name ?? "");

/** The stored text as a choice. Nothing stored, damaged text and a value of another shape read as the default. */
export function parseCapture(raw: string | null): CaptureChoice {
  if (!raw) return DEFAULT_CAPTURE;
  try {
    const stored = JSON.parse(raw) as Record<string, unknown> | null;
    if (!stored || typeof stored !== "object") return DEFAULT_CAPTURE;
    const choice = { ...DEFAULT_CAPTURE };
    for (const name of SOUND_SWITCHES) {
      const value = stored[name];
      if (typeof value === "boolean") choice[name] = value;
    }
    const { id, label } = (stored.microphone ?? {}) as Record<string, unknown>;
    if (typeof id === "string" && id && typeof label === "string") choice.microphone = { id, label };
    return choice;
  } catch {
    return DEFAULT_CAPTURE;
  }
}

export function loadCapture(): CaptureChoice {
  try {
    return parseCapture(localStorage.getItem("sound-settings"));
  } catch {
    return DEFAULT_CAPTURE;
  }
}

/** Keeps the choice; the default leaves nothing behind. */
export function saveCapture(choice: CaptureChoice): void {
  try {
    if (!choice.microphone && SOUND_SWITCHES.every((name) => choice[name])) localStorage.removeItem("sound-settings");
    else localStorage.setItem("sound-settings", JSON.stringify(choice));
  } catch {
    // Storage is full or switched off: the choice holds until the page is closed
  }
}
