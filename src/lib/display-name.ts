/** What the chat shows for a person: the name, or the part of the address before the @ when no name is set. */
export function displayName(user: { name: string | null; email: string }): string {
  return user.name?.trim() || user.email.split("@")[0];
}
