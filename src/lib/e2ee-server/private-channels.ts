import { NextResponse } from "next/server";
import { e2eeEnabled } from "./flag";

/**
 * The block on private channels while the encryption is on. The chat pages carry every channel of a server in the server's one
 * group, so what is written in a private channel reaches the device of every member. Until the pages give a private channel a
 * group of its own, none can be made and nothing is written in one. The routes that name a channel refuse here; an encrypted
 * message does not name its channel to the server, so the device refuses that one (see EncryptedServerWorkspace).
 */
export function privateChannelsBlocked(): boolean {
  return e2eeEnabled();
}

/** The 409 of a blocked request, with the sentence that says why (lib/private-channel-block.ts). */
export function privateChannelRefusal(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 409 });
}
