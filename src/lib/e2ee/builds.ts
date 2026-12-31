import { bare, parseKept, utf8 } from "./bytes";
import { decodeBody, encodeBody, sealEnvelope, type Body } from "./dm-protocol";
import type { E2eeEngine } from "./engine";

/**
 * Members' clients compare the build they run, inside the encrypted group (the lobby-cheater picture: the clients check each other
 * and the people do nothing).
 *
 * The chat origin's service worker pins one signed build manifest (public/chat-sw.js, docs/build-verification.md). Each client tells
 * the group which: the manifest's sequence, the sha384 of its bytes and a sha384 of the key that signed it, as a signed `build`
 * application message of the server's group. The server stores ciphertext and learns none of it. A client that reads another
 * member's report compares it with its own pin:
 *
 *  - `key`: the member's build was signed by another key than the one this client pinned. Whatever the sequence, that build is not
 *    one the owner's key vouches for here.
 *  - `unknown`: the same key and the same sequence, but another manifest hash: a build this client cannot match to the signed one.
 *  - `behind`: the same key and a lower sequence: a build the owner signed earlier, which the member has not updated from.
 *
 * A member on a newer build under the same key raises nothing: that is this client's own update to take, and the build guard
 * already asks for it. A member who has sent no report raises nothing either (an older client, or one with no pin).
 *
 * A report is believed only when its signature checks against the sender's identity key. The newest by the sender's own time wins,
 * so a member who replays someone's old report into the group does not move it. A person's other devices share one id and one
 * report is kept per person, so a device of mine on another build is not warned about by this one.
 */

/** What a client pins: the manifest's sequence, `sha384-…` of its bytes and `sha384-…` of the key text that signed it. */
export interface BuildPin {
  sequence: number;
  hash: string;
  key: string;
}

export type BuildMismatch = "key" | "unknown" | "behind";

export interface BuildWarning {
  userId: string;
  kind: BuildMismatch;
  theirs: BuildPin;
}

/** How a member's reported build stands against ours, or null when nothing is to be said. */
export function compareBuild(mine: BuildPin, theirs: BuildPin): BuildMismatch | null {
  if (theirs.key !== mine.key) return "key";
  if (theirs.sequence < mine.sequence) return "behind";
  if (theirs.sequence === mine.sequence && theirs.hash !== mine.hash) return "unknown";
  return null;
}

interface Peer extends BuildPin {
  /** The sender's own time on the report. */
  ts: number;
}
interface BuildRecord {
  v: 1;
  peers: Record<string, Peer>;
}
const record = (serverId: string) => `builds:${serverId}`;
const decode = (bytes: Uint8Array | null): BuildRecord => (bytes ? (parseKept(bytes) as BuildRecord) : { v: 1, peers: bare() });

export class ServerBuilds {
  constructor(private engine: E2eeEngine) {}

  private read(serverId: string): Promise<BuildRecord> {
    return this.engine.localRead(record(serverId)).then(decode);
  }

  /** Sends this client's pinned build into the server's group, signed. Safe to repeat: a report replaces the sender's last. */
  async publish(groupId: string, pin: BuildPin): Promise<void> {
    const body = encodeBody({ k: "build", seq: pin.sequence, hash: pin.hash, key: pin.key, ts: Date.now() });
    // Rebuilt through the parser first: a pin of the wrong shape is refused here and never signed
    decodeBody(body);
    const { userId, signature } = await this.engine.attest(groupId, body);
    await this.engine.send(groupId, sealEnvelope(userId, body, signature));
  }

  /**
   * Keeps the reports the channel reader found in the group (`ChannelMessages.receive` opens and signature-checks every message of
   * the group, and hands the `build` ones here, so a report is never acknowledged unseen). The newest by the sender's own time
   * wins; a report older than the one held, such as one replayed into the group, changes nothing.
   */
  async take(serverId: string, reports: { userId: string; body: Extract<Body, { k: "build" }> }[]): Promise<void> {
    if (reports.length === 0) return;
    await this.engine.localUpdate(record(serverId), (current) => {
      const r = decode(current);
      for (const { userId, body } of reports) {
        const held = r.peers[userId];
        if (!held || body.ts >= held.ts) r.peers[userId] = { sequence: body.seq, hash: body.hash, key: body.key, ts: body.ts };
      }
      return { data: utf8(JSON.stringify(r)), result: undefined };
    });
  }

  /** The warnings from what this device already holds for the server, with no read of the group. */
  async warnings(serverId: string, mine: BuildPin | null): Promise<BuildWarning[]> {
    const me = (await this.engine.whoami()).userId;
    return warningsFor((await this.read(serverId)).peers, me, mine);
  }
}

function warningsFor(peers: Record<string, Peer>, me: string, mine: BuildPin | null): BuildWarning[] {
  if (!mine) return [];
  const out: BuildWarning[] = [];
  for (const [userId, peer] of Object.entries(peers)) {
    if (userId === me) continue;
    const kind = compareBuild(mine, { sequence: peer.sequence, hash: peer.hash, key: peer.key });
    if (kind) out.push({ userId, kind, theirs: { sequence: peer.sequence, hash: peer.hash, key: peer.key } });
  }
  return out;
}
