// A production process with a missing Clerk secret or an empty AUTH_ALLOWED_ORIGINS stops here, at start,
// and not on the first sign-in.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateAuthConfig } = await import("@konrad-dahl/clerk-kit/next");
    validateAuthConfig();
  }
}
