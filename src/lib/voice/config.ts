import { e2eeEnabled } from "@/lib/e2ee-server/flag";

/**
 * Where the media server is and how the app proves itself to it. The server is LiveKit, run on the same box as the
 * app (with its TURN relay, so a phone on mobile data and a laptop behind a home router both get through). Nothing
 * here is secret except the API secret, and none of it reaches a browser but the address to connect to.
 *
 * The names of the settings are in VOICE_ENV and nowhere else, so a rename is one edit.
 */

export const VOICE_ENV = {
  /** The address a browser connects to: wss://host (ws:// for a local server). */
  url: "LIVEKIT_URL",
  /** The address this app calls for the server API; when it is not set, the address above with ws turned into http. */
  apiUrl: "LIVEKIT_API_URL",
  apiKey: "LIVEKIT_API_KEY",
  apiSecret: "LIVEKIT_API_SECRET",
} as const;

export interface VoiceConfig {
  /** What a browser connects to (ws or wss). */
  url: string;
  /** What this app calls for the server API (http or https), without a trailing slash. */
  apiUrl: string;
  apiKey: string;
  apiSecret: string;
}

type Env = Record<string, string | undefined>;

/** The address as a base for calls (no trailing slashes), or null when it is not an http, https, ws or wss address. */
function clean(value: string | undefined, protocols: string[]): string | null {
  const text = value?.trim();
  if (!text) return null;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (!protocols.includes(parsed.protocol)) return null;
  return text.replace(/\/+$/, "");
}

/**
 * The media server's settings from the environment, or null when voice is not set up: every one of the address, the
 * key and the secret has to be there. A null makes the voice routes answer 503.
 */
export function readVoiceConfig(env: Env = process.env): VoiceConfig | null {
  const url = clean(env[VOICE_ENV.url], ["ws:", "wss:", "http:", "https:"]);
  const apiKey = env[VOICE_ENV.apiKey]?.trim();
  const apiSecret = env[VOICE_ENV.apiSecret]?.trim();
  if (!url || !apiKey || !apiSecret) return null;

  const apiUrl = clean(env[VOICE_ENV.apiUrl], ["http:", "https:"]) ?? url.replace(/^ws(s?):/, "http$1:");
  // A browser connects over ws or wss; livekit-client takes an http address too, but the page's own scheme is what it checks.
  return { url: url.replace(/^http(s?):/, "ws$1:"), apiUrl, apiKey, apiSecret };
}

/**
 * Whether there are calls here: the media server is set up, and the encryption is on, since the keys of a call are those of the
 * server's encrypted group and no call is made without them. Without both, the owner's "voice channel" choice goes away, so
 * nobody makes a room that cannot be joined.
 */
export function voiceAvailable(env: Env = process.env): boolean {
  return readVoiceConfig(env) !== null && e2eeEnabled(env);
}
