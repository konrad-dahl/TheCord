import { z } from "zod";
import { cleanPlainText, characterCount } from "./plain-text";
import { REPORT_NOTE_MAX, REPORT_REASONS } from "@/lib/moderation";
import { evidenceSchema } from "@/lib/e2ee-server/report-evidence";

const id = (what: string) => z.string({ message: `${what} must be an id` }).min(1, `${what} must be an id`).max(100, `${what} must be an id`);

const reason = z.enum(REPORT_REASONS, { message: "Pick a reason from the list" });

/** The reporter's own line: cleaned like a reason, up to REPORT_NOTE_MAX characters, and an empty one is none. */
const note = z
  .string({ message: "The note must be text" })
  .transform(cleanPlainText)
  .refine((text) => characterCount(text) <= REPORT_NOTE_MAX, `The note must be ${REPORT_NOTE_MAX} characters or less`)
  .nullish()
  .transform((text) => (text ? text : null));

/**
 * The body of POST /api/reports: what is reported (a channel message, a direct message or a person), why and an
 * optional line. A person reported from a server's member list carries that server, so the report goes to its moderators;
 * without one the report is about a person met in a direct conversation and goes to the site's owner.
 *
 * `e2eeMessage` is a message of an end-to-end encrypted conversation, which the server cannot read: the reporter's device sends
 * the message as its sender signed it with the sender's key log (see src/lib/e2ee-server/report-evidence.ts), and the report
 * goes to the site's owner like any report of a direct message.
 */
export const createReportSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("message"), messageId: id("messageId"), reason, note }),
  z.object({ kind: z.literal("directMessage"), messageId: id("messageId"), reason, note }),
  z.object({ kind: z.literal("e2eeMessage"), conversationId: id("conversationId"), evidence: evidenceSchema, reason, note }),
  z.object({ kind: z.literal("user"), userId: id("userId"), serverId: id("serverId").nullish(), reason, note }),
]);

export type CreateReportInput = z.infer<typeof createReportSchema>;

/** The body of POST /api/blocks. */
export const blockUserSchema = z.object({ userId: id("userId") });
