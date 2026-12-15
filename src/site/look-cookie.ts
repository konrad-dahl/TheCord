import { cookies } from "next/headers";
import { LOOK_COOKIE, parseLook, type Look } from "@/site/look";

/** The look the request's cookie asks for, or null for the app's own. */
export async function readLook(): Promise<Look | null> {
  return parseLook((await cookies()).get(LOOK_COOKIE)?.value);
}
