// The people and the channels the private-channel tests share: one server with a public channel and a private one, and the
// five ways a person can stand to them. Every test of a reader runs the whole table, so a reader that forgets the rule fails for exactly one of them.
//
//   owner      the server's owner: reads every channel
//   moderator  a moderator: reads every channel, and is not on the list of the private one
//   member     a guest listed on the private channel
//   outsider   a guest who is not listed on it
//   stranger   not in the server at all
export const cast = {
  owner: "olga",
  moderator: "mats",
  member: "lina",
  outsider: "otto",
  stranger: "sven",
} as const;

export type Person = keyof typeof cast;

export const SERVER = "s1";
export const PUBLIC = "pub";
export const PRIVATE = "priv";

/** Who reads the public channel and who reads the private one. A stranger reads neither. */
export const reads: Record<"public" | "private", Record<Person, boolean>> = {
  public: { owner: true, moderator: true, member: true, outsider: true, stranger: false },
  private: { owner: true, moderator: true, member: true, outsider: false, stranger: false },
};

/** One row for each person and channel: `describe.each(matrix)`. */
export const matrix = (["public", "private"] as const).flatMap((channel) =>
  (Object.keys(cast) as Person[]).map((person) => ({ channel, person, reads: reads[channel][person] })),
);

/** The id of the channel by kind. */
export const channelId = (kind: "public" | "private") => (kind === "public" ? PUBLIC : PRIVATE);

/** The shape every fake database has for setting the cast up: users, one server, the channels and the list of the private one. */
export interface CastDb {
  addUser(id: string, name?: string | null): void;
  join(userId: string, serverId: string, role?: string): unknown;
  listOn(channelId: string, userId: string): void;
}

/** Everyone but the stranger joins the server; the stranger has an account of their own and no membership. */
export function seatTheCast(db: CastDb, addServer: () => void, addChannels: (isPrivate: (id: string) => boolean) => void) {
  for (const id of Object.values(cast)) db.addUser(id, id[0].toUpperCase() + id.slice(1));
  addServer();
  addChannels((id) => id === PRIVATE);
  db.join(cast.owner, SERVER, "OWNER");
  db.join(cast.moderator, SERVER, "MODERATOR");
  db.join(cast.member, SERVER, "GUEST");
  db.join(cast.outsider, SERVER, "GUEST");
  db.listOn(PRIVATE, cast.member);
}
