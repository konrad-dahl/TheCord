/** The name the chat shows for a person. Every row is made with one (src/lib/auth.ts); a row without it is shown as a question mark. */
export function displayName(user: { name: string | null }): string {
  return user.name?.trim() || "?";
}
