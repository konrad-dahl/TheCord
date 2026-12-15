import { z } from "zod";
import { SERVER_DESCRIPTION_MAX } from "../pictures";
import { plainTextSchema } from "./plain-text";

/**
 * Create Server validation schema
 * - Name: 3-100 characters, trimmed
 * - isRestricted: Optional boolean (defaults to false)
 */
export const createServerSchema = z.object({
  name: z
    .string()
    .min(3, "Server name must be at least 3 characters")
    .max(100, "Server name must be 100 characters or less")
    .trim(),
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
    name: z
      .string()
      .min(3, "Server name must be at least 3 characters")
      .max(100, "Server name must be 100 characters or less")
      .trim()
      .optional(),
    isRestricted: z.boolean().optional(),
    description: plainTextSchema(SERVER_DESCRIPTION_MAX, "Description must be 240 characters or less").optional(),
  })
  .refine((data) => data.name !== undefined || data.isRestricted !== undefined || data.description !== undefined, {
    message: "At least one field must be provided",
  });

export type CreateServerInput = z.infer<typeof createServerSchema>;
export type UpdateServerInput = z.infer<typeof updateServerSchema>;
