import { z } from "zod";

/**
 * Update Member Role validation schema
 * - Role: Must be MODERATOR or GUEST (OWNER is immutable)
 */
export const updateMemberRoleSchema = z.object({
  role: z.enum(["MODERATOR", "GUEST"], {
    message: "Role must be MODERATOR or GUEST",
  }),
});

export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;

/**
 * Transfer ownership validation schema
 * - userId: the account of the member who becomes the owner (an id, not a membership id)
 */
export const transferOwnershipSchema = z.object({
  userId: z.string({ message: "A member to hand the server over to is required" }).min(1, "A member to hand the server over to is required"),
});

export type TransferOwnershipInput = z.infer<typeof transferOwnershipSchema>;
