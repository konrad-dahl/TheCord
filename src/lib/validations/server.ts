import { z } from "zod";
import { SERVER_DESCRIPTION_MAX } from "../pictures";
import { sealedNameSchema } from "../sealed-names";
import { cleanPlainText, characterCount, isBlankText, plainTextSchema } from "./plain-text";

export const SERVER_NAME_MIN = 3;
export const SERVER_NAME_MAX = 100;

/**
 * A server's name: cleaned the way a description is (control characters, direction marks and zero-width characters
 * become a space, runs of space become one, the ends are trimmed; a zero-width joiner inside an emoji sequence stays)
 * and checked after that, so what is stored is what the check saw. 3 to 100 characters, and not only invisible ones.
 */
export const serverNameSchema = z
  .string()
  .transform(cleanPlainText)
  .refine((name) => !isBlankText(name) && characterCount(name) >= SERVER_NAME_MIN, "Server name must be at least 3 characters")
  .refine((name) => characterCount(name) <= SERVER_NAME_MAX, "Server name must be 100 characters or less");

/**
 * Create Server validation schema
 * - Name: 3-100 characters, cleaned
 * - isRestricted: Optional boolean (defaults to false)
 */
export const createServerSchema = z.object({
  name: serverNameSchema,
  isRestricted: z.boolean().optional().default(false),
});

/**
 * Update Server validation schema
 * - Name: Optional, 3-100 characters if provided
 * - isRestricted: Optional boolean
 * - description: Optional plain text of up to 240 characters; an empty one clears it (null)
 * - At least one field must be provided
 */
export const updateServerSchema = z
  .object({
    name: serverNameSchema.optional(),
    // The name of a server on end-to-end encryption, sealed on the owner's device; `name` is refused there
    sealedName: sealedNameSchema.optional(),
    isRestricted: z.boolean().optional(),
    description: plainTextSchema(SERVER_DESCRIPTION_MAX, "Description must be 240 characters or less").optional(),
  })
  .refine((data) => data.name !== undefined || data.sealedName !== undefined || data.isRestricted !== undefined || data.description !== undefined, {
    message: "At least one field must be provided",
  });

export type CreateServerInput = z.infer<typeof createServerSchema>;
export type UpdateServerInput = z.infer<typeof updateServerSchema>;
