import { z } from "zod";
import { TAB_ID_PATTERN } from "@/lib/realtime/tab";

/** The body of POST /api/presence: which tab, and whether it is in front. */
export const tabVisibilitySchema = z.object({
  tab: z.string().regex(TAB_ID_PATTERN, "Invalid tab"),
  visible: z.boolean(),
});

export type TabVisibilityInput = z.infer<typeof tabVisibilitySchema>;
