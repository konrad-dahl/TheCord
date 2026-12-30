import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { VoiceConfig } from "./config";
import { voiceE2eeEnabled } from "./e2ee-flag";

/**
 * Everything the app says to the LiveKit server and hears from it, without LiveKit's SDK: an access token is an HS256
 * JWT, the server API is JSON over HTTP (Twirp), and a webhook is a JSON body with a signed header. Server code only.
 */

/**
 * How long a token for joining a room is good for. A token is only needed to connect, but a client that loses its
 * connection for good asks for a new one, so this is also how long a person who was removed (kicked, banned, timed
 * out) could still use a token they already hold. Ten minutes keeps that short.
 */
export const JOIN_TOKEN_TTL_SECONDS = 10 * 60;

/**
 * The same while calls are end-to-end encrypted. The browser has the call's key before it asks for a token and connects at once,
 * and a token that outlives a leave is a way to listen without being on the list.
 */
export const ENCRYPTED_JOIN_TOKEN_TTL_SECONDS = 60;

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** A JWT signed with HS256, the way LiveKit signs and checks its tokens. */
export function signJwt(secret: string, claims: Record<string, unknown>): string {
  const head = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(claims));
  const signature = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${signature}`;
}

/** The claims of a JWT signed with this secret that is not out of date, or null for anything else. */
export function verifyJwt(secret: string, token: string, nowSeconds = Math.floor(Date.now() / 1000)): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [head, body, signature] = parts;

  let header: { alg?: unknown };
  try {
    header = JSON.parse(Buffer.from(head, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null;

  const expected = createHmac("sha256", secret).update(`${head}.${body}`).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims !== "object" || claims === null) return null;
  if (typeof claims.exp === "number" && claims.exp <= nowSeconds) return null;
  if (typeof claims.nbf === "number" && claims.nbf > nowSeconds + 60) return null;
  return claims;
}

export interface JoinTokenInput {
  /** The room: the voice channel's id. */
  room: string;
  /** Who the person is in the room: their user id. It is what the webhook and the server API name them by. */
  identity: string;
  /** What the others see the person as in the media client. */
  name: string;
  /** Whether the person may send sound. A listener (a guest in a restricted server, a muted member) may not. */
  canPublish: boolean;
  /**
   * What the others in the room are told about this connection: the id of the device it encrypts from, when calls are
   * encrypted. The person cannot change it, since the token gives no right to.
   */
  metadata?: string;
}

/**
 * The token a browser connects to the room with. It lets the person into this one room, to hear everyone and, when
 * canPublish is set, to send their microphone: not a camera, not a screen, not data messages.
 */
export function mintJoinToken(config: VoiceConfig, input: JoinTokenInput, nowSeconds = Math.floor(Date.now() / 1000)): string {
  return signJwt(config.apiSecret, {
    iss: config.apiKey,
    sub: input.identity,
    name: input.name,
    ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    exp: nowSeconds + (voiceE2eeEnabled() ? ENCRYPTED_JOIN_TOKEN_TTL_SECONDS : JOIN_TOKEN_TTL_SECONDS),
    nbf: nowSeconds,
    video: {
      room: input.room,
      roomJoin: true,
      canPublish: input.canPublish,
      canSubscribe: true,
      canPublishData: false,
      canPublishSources: input.canPublish ? ["microphone"] : [],
    },
  });
}

/** The claims a webhook request is made of once it is checked: the event and who it is about. */
export interface VoiceWebhookEvent {
  event: string;
  /** The room's name: the voice channel's id. */
  room: string | null;
  /** The participant's identity: the user id. */
  identity: string | null;
  /** When that connection began, in milliseconds since 1970, when the server says. */
  joinedAtMs: number | null;
  /**
   * How the track the event is about is encrypted: "NONE", "GCM" or "CUSTOM". Absent when the event names no track.
   * Protobuf JSON leaves out a field at its default, so a track that names no encryption is "NONE".
   */
  trackEncryption?: string;
}

/** An int64 as protobuf JSON writes it (a string) or as a number. */
function toNumber(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/**
 * Check a webhook request and read it. LiveKit signs the call: the Authorization header is a JWT made with the API
 * secret, and its sha256 claim is the digest of the exact body. Anything that is not signed with our key, or whose
 * body is not the one that was signed, is refused (null).
 */
export function readWebhook(config: VoiceConfig, authorization: string | null, rawBody: string): VoiceWebhookEvent | null {
  if (!authorization) return null;
  const claims = verifyJwt(config.apiSecret, authorization.replace(/^Bearer\s+/i, "").trim());
  if (!claims || claims.iss !== config.apiKey || typeof claims.sha256 !== "string") return null;

  const digest = createHash("sha256").update(rawBody).digest();
  const signed = Buffer.from(claims.sha256, "base64");
  if (signed.length !== digest.length || !timingSafeEqual(signed, digest)) return null;

  let body: {
    event?: unknown;
    room?: { name?: unknown };
    participant?: { identity?: unknown; joinedAt?: unknown; joinedAtMs?: unknown };
    track?: { encryption?: unknown };
  };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (typeof body.event !== "string") return null;

  const joinedAtMs = toNumber(body.participant?.joinedAtMs);
  const joinedAt = toNumber(body.participant?.joinedAt);
  return {
    event: body.event,
    room: typeof body.room?.name === "string" ? body.room.name : null,
    identity: typeof body.participant?.identity === "string" ? body.participant.identity : null,
    joinedAtMs: joinedAtMs ?? (joinedAt === null ? null : joinedAt * 1000),
    ...(body.track ? { trackEncryption: typeof body.track.encryption === "string" ? body.track.encryption : "NONE" } : {}),
  };
}

/** The media server did not do what was asked: it was unreachable or answered with an error. */
export class MediaServerError extends Error {
  constructor(
    readonly action: string,
    readonly status: number | null,
  ) {
    super(`The media server failed on ${action}${status ? ` (${status})` : ""}`);
  }
}

/** How long a call to the media server may take before it counts as failed. */
const CALL_TIMEOUT_MS = 5_000;

/**
 * One call of the media server's RoomService. A 404 is the answer "no such room or participant", which for every call
 * made here is as good as done: it returns null. Any other failure throws MediaServerError.
 */
async function askRoomService(config: VoiceConfig, room: string, action: string, body: Record<string, unknown>): Promise<Response | null> {
  const token = signJwt(config.apiSecret, {
    iss: config.apiKey,
    exp: Math.floor(Date.now() / 1000) + 60,
    video: { roomAdmin: true, room },
  });

  let response: Response;
  try {
    response = await fetch(`${config.apiUrl}/twirp/livekit.RoomService/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    throw new MediaServerError(action, null);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new MediaServerError(action, response.status);
  return response;
}

/** A call whose answer holds nothing: whether there was somebody, or a room, to do it to. */
const callRoomService = async (...args: Parameters<typeof askRoomService>) => (await askRoomService(...args)) !== null;

/**
 * Disconnect a person from a room. False when they were not in it. While calls are end-to-end encrypted the media server is also
 * told to take no token for this person and room that was made before now, so one they kept does not let them back in; one made
 * for a new join is of this second or later.
 */
export function removeParticipant(config: VoiceConfig, room: string, identity: string): Promise<boolean> {
  return callRoomService(config, room, "RemoveParticipant", { room, identity, ...(voiceE2eeEnabled() && { revoke_token_ts: Math.floor(Date.now() / 1000) }) });
}

/** The device a person is in an encrypted room with (their token's metadata), or null when they are not in it or name none. */
export async function participantDevice(config: VoiceConfig, room: string, identity: string): Promise<string | null> {
  const answer = (await (await askRoomService(config, room, "GetParticipant", { room, identity }))?.json()) as { metadata?: unknown } | undefined;
  return typeof answer?.metadata === "string" && answer.metadata ? answer.metadata : null;
}

/**
 * Give a person in a room the right to send sound, or take it away. Taking it away stops what they are sending at
 * once, on the media server, whatever their own client does. False when they were not in the room.
 */
export function setCanPublish(config: VoiceConfig, room: string, identity: string, canPublish: boolean): Promise<boolean> {
  return callRoomService(config, room, "UpdateParticipant", {
    room,
    identity,
    permission: {
      can_subscribe: true,
      can_publish: canPublish,
      can_publish_data: false,
      can_publish_sources: canPublish ? ["MICROPHONE"] : [],
    },
  });
}

/** Close a room and disconnect everyone in it (the channel was deleted). False when there was no such room. */
export function deleteRoom(config: VoiceConfig, room: string): Promise<boolean> {
  return callRoomService(config, room, "DeleteRoom", { room });
}
