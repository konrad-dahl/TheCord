// Stands in for "@prisma/client" in the chat client's bundle. The components import the role enum from it as a value; the real package
// resolves, for a browser, to a file the generated client writes outside the package (and `prisma generate` runs after this build in
// pnpm run build). The three names are the ones in prisma/schema.prisma, which src/__tests__/chat-client-shims.test.tsx compares.
export const MemberRole = { OWNER: "OWNER", MODERATOR: "MODERATOR", GUEST: "GUEST" } as const;
export type MemberRole = (typeof MemberRole)[keyof typeof MemberRole];
