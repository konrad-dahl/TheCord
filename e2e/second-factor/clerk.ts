// @clerk/nextjs for the screenshot check: a session that signs out by doing nothing.
export const useClerk = () => ({ signOut: async () => undefined });
