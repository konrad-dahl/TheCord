import { z } from "zod";

/**
 * POST /api/user/terms: the version the person was shown, and both ticks. The ticks must be exactly true; whether the
 * version is the current one is the route's question: a stale version is a conflict (409) and a malformed request is a 400.
 */
export const acceptTermsSchema = z.object({
  version: z.string({ error: "Terms version is required" }).min(1, "Terms version is required"),
  terms: z.literal(true, { error: "You must accept the terms" }),
  age: z.literal(true, { error: "You must confirm that you are at least 13, and if you are under 18 that your parent or guardian has agreed" }),
});

export type AcceptTermsInput = z.infer<typeof acceptTermsSchema>;
