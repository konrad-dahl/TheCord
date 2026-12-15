import { z } from "zod";
import { cleanPlainText, characterCount } from "./plain-text";
import { REASON_MAX, TIMEOUT_MAX_SECONDS, TIMEOUT_MIN_SECONDS } from "@/lib/moderation";

/** A reason that has to be there: a ban, a timeout and the removal of someone else's message each carry one. */
const requiredReason = z
  .string({ message: "A reason is required" })
  .transform(cleanPlainText)
  .refine((text) => text !== "", "A reason is required")
  .refine((text) => characterCount(text) <= REASON_MAX, `A reason must be ${REASON_MAX} characters or less`);

/** A reason that may be left out: a kick, an unban and the lifting of a timeout take one if the person gives it. */
const optionalReason = z
  .string()
  .transform(cleanPlainText)
  .refine((text) => characterCount(text) <= REASON_MAX, `A reason must be ${REASON_MAX} characters or less`)
  .nullish();

export const banMemberSchema = z.object({ reason: requiredReason });

export const timeoutMemberSchema = z.object({
  durationSeconds: z
    .number({ message: "The length of a timeout must be a whole number of seconds" })
    .int("The length of a timeout must be a whole number of seconds")
    .min(TIMEOUT_MIN_SECONDS, "A timeout lasts at least one minute")
    .max(TIMEOUT_MAX_SECONDS, "A timeout lasts at most one week"),
  reason: requiredReason,
});

export const removeMessageSchema = z.object({ reason: requiredReason });

export const optionalReasonSchema = z.object({ reason: optionalReason });

export type BanMemberInput = z.infer<typeof banMemberSchema>;
export type TimeoutMemberInput = z.infer<typeof timeoutMemberSchema>;
