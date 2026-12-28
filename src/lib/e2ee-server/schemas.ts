import { z } from "zod";
import { bytesSchema } from "./bytes";
import {
  CERTIFICATE_MAX_BYTES,
  COMMIT_MAX_BYTES,
  ENROLMENT_ANSWER_MAX_BYTES,
  ENROLMENT_REQUEST_MAX_BYTES,
  KEY_LOG_ENTRY_MAX_BYTES,
  KEY_PACKAGES_PER_UPLOAD,
  KEY_PACKAGE_MAX_BYTES,
  MAX_ADDS_PER_COMMIT,
  MAX_NOTIFY,
  MAX_REMOVES_PER_COMMIT,
  MESSAGE_MAX_BYTES,
  REF_MAX_BYTES,
  RECOVERY_BLOB_MAX_BYTES,
  RECOVERY_PROOF_BYTES,
  RECOVERY_WRAP_MAX_BYTES,
  REF_MIN_BYTES,
  WELCOME_MAX_BYTES,
} from "./limits";

/** An id the browser makes for a device or a message: a UUID in its lower case form. */
export const uuidSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "Not a valid id");

/** An epoch or a sequence number: a whole number the browser can hold exactly. */
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const registerDeviceSchema = z.strictObject({
  deviceId: uuidSchema,
  certificate: bytesSchema(CERTIFICATE_MAX_BYTES),
});

export const uploadKeyPackagesSchema = z.strictObject({
  keyPackages: z
    .array(
      z.strictObject({
        ref: bytesSchema(REF_MAX_BYTES, REF_MIN_BYTES),
        keyPackage: bytesSchema(KEY_PACKAGE_MAX_BYTES),
        lastResort: z.boolean().optional(),
        expiresAt: z.iso.datetime(),
      }),
    )
    .min(1)
    .max(KEY_PACKAGES_PER_UPLOAD),
});

export const claimKeyPackagesSchema = z.strictObject({
  /** Only these devices of the person, when given; otherwise every live one. */
  deviceIds: z.array(uuidSchema).min(1).max(20).optional(),
});

export const createGroupSchema = z.strictObject({
  deviceId: uuidSchema,
  serverId: z.string().min(1).max(64).nullable().optional(),
  /** The private channel the group is the readers of (needs the channel's server in `serverId`). */
  channelId: z.string().min(1).max(64).optional(),
  /** The id the device chose for a server's group and wrote down before asking, so asking again finishes the same group. */
  groupId: uuidSchema.optional(),
  /** A standing group of the server or channel that the device does not hold and that nobody finished. */
  replaces: uuidSchema.optional(),
}).refine((body) => !!body.serverId || (body.groupId === undefined && body.replaces === undefined), {
  message: "only the group of a server has a chosen id",
});

export const commitSchema = z.strictObject({
  /** The device that makes the commit. */
  deviceId: uuidSchema,
  /** The epoch the sender saw the group in: the commit applies only if the group is still in it. */
  epoch: count,
  commit: bytesSchema(COMMIT_MAX_BYTES),
  /** The one welcome of the commit, the same message for every device it adds (RFC 9420). Sent exactly when `adds` is not empty. */
  welcome: bytesSchema(WELCOME_MAX_BYTES).optional(),
  adds: z.array(z.strictObject({ deviceId: uuidSchema })).max(MAX_ADDS_PER_COMMIT).default([]),
  removes: z.array(uuidSchema).max(MAX_REMOVES_PER_COMMIT).default([]),
}).refine((body) => (body.adds.length > 0) === (body.welcome !== undefined), {
  message: "a welcome comes with the devices a commit adds, and only then",
});

export const cursorSchema = z.strictObject({
  deviceId: uuidSchema,
  /** The number of the last message the device has gone through. */
  seq: count,
  /** The epoch it has reached. */
  epoch: count,
});

export const sendMessageSchema = z.strictObject({
  deviceId: uuidSchema,
  /** The epoch the message was encrypted in: refused when the group has moved on. */
  epoch: count,
  clientId: uuidSchema,
  ciphertext: bytesSchema(MESSAGE_MAX_BYTES),
  /**
   * The people the sender's device says to alert with a push to a closed browser: those a new message mentions, or the other person of
   * a direct conversation, and nobody for an edit, a reaction, a delete or a read marker. Used for that push only and never stored.
   */
  notify: z.array(z.string().min(1).max(64)).max(MAX_NOTIFY).optional(),
});

export const pendingJoinSchema = z.strictObject({ deviceId: uuidSchema });

export const keyLogSchema = z.strictObject({
  /** The hash of the last entry the sender saw (32 bytes), or 32 zero bytes for the first. */
  prevHash: bytesSchema(32, 32),
  entry: bytesSchema(KEY_LOG_ENTRY_MAX_BYTES),
});

// ---- identity recovery and enrolment ----

export const recoverySchema = z.strictObject({
  /** The secret-storage blob: the identity seed sealed in the browser under the recovery key. */
  blob: bytesSchema(RECOVERY_BLOB_MAX_BYTES),
  /** A value derived from the recovery key; the server keeps its SHA-256 and compares what it is shown later. */
  proof: bytesSchema(RECOVERY_PROOF_BYTES, RECOVERY_PROOF_BYTES),
  /** The person has read that losing every device and the key loses the history. Nothing is stored without it. */
  acknowledged: z.literal(true, { error: "acknowledgement_required" }),
});

export const recoveryReleaseSchema = z.strictObject({
  proof: bytesSchema(RECOVERY_PROOF_BYTES, RECOVERY_PROOF_BYTES),
  /** Release by the proof of this passkey's PRF output instead of the recovery key's; the wrap comes with the blob. */
  passkeyId: z.string().min(1).max(64).optional(),
});

export const recoveryPasskeySchema = z.strictObject({
  wrap: bytesSchema(RECOVERY_WRAP_MAX_BYTES),
  proof: bytesSchema(RECOVERY_PROOF_BYTES, RECOVERY_PROOF_BYTES),
});

export const enrolmentSchema = z.strictObject({ request: bytesSchema(ENROLMENT_REQUEST_MAX_BYTES) });
export const enrolmentAnswerSchema = z.strictObject({ answer: bytesSchema(ENROLMENT_ANSWER_MAX_BYTES) });

/** A browser's subscription as `PushSubscription.toJSON()` gives it, with the language of the two words it is shown. */
export const pushSubscriptionSchema = z.strictObject({
  endpoint: z.string().min(1).max(2048),
  keys: z.strictObject({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{86,88}$/, "Not a valid key"), auth: z.string().regex(/^[A-Za-z0-9_-]{22,24}$/, "Not a valid key") }),
  language: z.enum(["en", "sv"]),
});

export const pushUnsubscribeSchema = z.strictObject({ endpoint: z.string().min(1).max(2048) });
