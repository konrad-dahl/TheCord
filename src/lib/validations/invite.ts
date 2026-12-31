import { z } from "zod";
import { INVITE_EXPIRIES, MAX_INVITE_USES } from "@/lib/invites";
import { bytesSchema } from "@/lib/e2ee-server/bytes";
import { INVITE_PREVIEW_MAX_BYTES, INVITE_PREVIEW_MIN_BYTES } from "@/lib/e2ee-server/limits";

/** POST /api/invites/preview and POST /api/servers/join: the secret of the invite, as it stood in the fragment of the link. */
export const inviteTokenSchema = z.object({
  token: z.string({ error: "The invite token is required" }).regex(/^[A-Za-z0-9_-]{6,64}$/, "The invite token is not valid"),
});

/** POST /api/servers/[id]/invite/regenerate: both are optional (a week, no limit). */
export const newInviteSchema = z
  .object({
    expiresIn: z.enum(Object.keys(INVITE_EXPIRIES) as [keyof typeof INVITE_EXPIRIES, ...Array<keyof typeof INVITE_EXPIRIES>], {
      error: "The invite must expire in 1 hour, 1 day, 7 days or 30 days",
    }).optional(),
    maxUses: z
      .number({ error: "The use limit must be a whole number" })
      .int("The use limit must be a whole number")
      .min(1, "The use limit must be at least 1")
      .max(MAX_INVITE_USES, `The use limit must be at most ${MAX_INVITE_USES}`)
      .nullable()
      .optional(),
    /** With the encryption on: the card of the link sealed in the browser (see src/lib/e2ee/invite.ts); the key is in the fragment, not here. */
    preview: bytesSchema(INVITE_PREVIEW_MAX_BYTES, INVITE_PREVIEW_MIN_BYTES).optional(),
  })
  .strict();

/** PUT /api/servers/[id]/invite/card: the link that works now, and its card sealed in the browser. */
export const inviteCardSchema = z
  .object({ inviteCode: inviteTokenSchema.shape.token, preview: bytesSchema(INVITE_PREVIEW_MAX_BYTES, INVITE_PREVIEW_MIN_BYTES) })
  .strict();

/** POST /api/servers/[id]/join-requests/[userId] */
export const joinDecisionSchema = z.object({
  decision: z.enum(["accept", "refuse"], { error: "The decision must be accept or refuse" }),
});

/** PUT /api/servers/[id]/join-approval */
export const joinApprovalSchema = z.object({
  required: z.boolean({ error: "required must be true or false" }),
});
