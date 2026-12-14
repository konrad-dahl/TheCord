/**
 * The name the chat shows for a person: the name, or the part of the address before the @ when no name is set.
 * Server code only. The address stays on the server, so a browser gets the finished name from `toPublicUser`.
 */
export function displayName(user: { name: string | null; email: string }): string {
  return user.name?.trim() || user.email.split("@")[0];
}
