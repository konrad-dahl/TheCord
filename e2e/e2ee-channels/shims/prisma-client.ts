// @prisma/client for the page of the two-browser channel check: the browser build of the package, which Next resolves by itself, holds
// the enums the components read and nothing else.
export const MemberRole = { OWNER: "OWNER", MODERATOR: "MODERATOR", GUEST: "GUEST" } as const;
export type MemberRole = (typeof MemberRole)[keyof typeof MemberRole];
