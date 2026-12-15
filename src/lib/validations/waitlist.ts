import { z } from "zod";

/** The longest an email address can be (RFC 5321). */
export const EMAIL_MAX = 254;

/**
 * The body of POST /api/waitlist: the address, the language of the page it was given on and the ticked consent. `website` is
 * the honeypot (a field no person sees); the route reads it before it validates anything else. The address is trimmed and
 * lower-cased here, so "Anna@Example.SE" and "anna@example.se" are one row.
 */
export const waitlistSchema = z.object({
  email: z
    .string({ message: "Enter an email address" })
    .trim()
    .toLowerCase()
    .max(EMAIL_MAX, "Enter an email address")
    .regex(/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/, "Enter an email address"),
  lang: z.enum(["sv", "en"], { message: "The language must be sv or en" }),
  consent: z.literal(true, { message: "Consent is required" }),
  website: z.unknown().optional(),
});
