// Stands in for components/auth/ClerkSignOut in the chat client's bundle. The chat origin loads no Clerk code, and the sign-out button
// draws a link to the main origin there (the chat frame sets ChatOriginContext), so the Clerk version is never drawn; this keeps
// its code out of the bundle.
export default function ClerkSignOut() {
  return null;
}
