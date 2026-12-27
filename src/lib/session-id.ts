import { auth } from "@clerk/nextjs/server";

/** The id of the Clerk session the request carries, or null (no session, or no Clerk context to read it from, as on the chat host, where `readSession` is what answers). */
export async function currentSessionId(): Promise<string | null> {
  try {
    const session = await auth();
    return typeof session?.sessionId === "string" ? session.sessionId : null;
  } catch {
    return null;
  }
}
