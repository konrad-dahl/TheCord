import { utf8 } from "./bytes";
import type { Mls } from "./wasm/pkg/mls";

/**
 * The key of a voice room for the epoch the server's group is in: MLS-Exporter("thecord-voice-v1", channelId, 32) (RFC 9420,
 * section 8.5). Every device of the epoch gets the same one, every commit changes it, and a device that was taken out cannot make
 * the next. The bytes stay in the worker: what leaves it is an HKDF key that cannot be exported, from which the page derives a key
 * for each sender (src/lib/voice/key-provider.ts).
 */
const VOICE_LABEL = "thecord-voice-v1";

export async function exportVoiceKey(mls: Pick<Mls, "export_secret">, groupId: string, channelId: string): Promise<CryptoKey> {
  const secret = mls.export_secret(utf8(groupId), VOICE_LABEL, utf8(channelId), 32);
  try {
    return await crypto.subtle.importKey("raw", secret as BufferSource, "HKDF", false, ["deriveBits"]);
  } finally {
    secret.fill(0);
  }
}
