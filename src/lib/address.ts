import type { User } from "@prisma/client";
import { acceptedMacs, mac, open, seal, sealedWithCurrentKey } from "./second-factor/crypto";

/**
 * A person's email address as the database holds it: sealed (AES-256-GCM, bound to the row's id), with a keyed hash beside it
 * that finds a live account by its address. Whoever reads the table, a dump or a query log sees neither the address nor
 * whether two rows share one. It is no protection against somebody who can also read the server's own key (TWO_FACTOR_KEY):
 * the server has to know the address to write to it. docs/privacy-and-data.md says both.
 *
 * `User.sealedEmail` is opened here and nowhere else. A row written before the addresses were sealed, and a seeded demo row,
 * holds the address as it is, which is told apart by its @; src/lib/address-sealing.ts seals what is left of those.
 */

/** A person's row with its address readable: what the sign-in hands to the rest of the server. */
export type Account = User & { email: string };

type Sealed = Pick<User, "id" | "sealedEmail">;

/** The address in a row. */
export const emailOf = (row: Sealed): string => (isPlain(row.sealedEmail) ? row.sealedEmail : open(row.sealedEmail, row.id, "email"));

export const openAccount = (row: User): Account => ({ ...row, email: emailOf(row) });

const isPlain = (stored: string): boolean => stored.includes("@");

const spelled = (email: string): string => email.trim().toLowerCase();

/** The two columns that hold `email` in the row `id`. */
export function sealedColumns(id: string, email: string): { sealedEmail: string; emailHash: string } {
  return { sealedEmail: seal(email, id, "email"), emailHash: mac("email-lookup", spelled(email)) };
}

/** What finds the rows of an address, in any case of its letters: under each accepted key, or still unsealed. */
export function holdsEmail(email: string) {
  return {
    OR: [{ emailHash: { in: acceptedMacs("email-lookup", spelled(email)) } }, { sealedEmail: { equals: email, mode: "insensitive" as const } }],
  };
}

/** Whether a row's address is sealed under the current key, with its hash. */
export const isSealed = (row: Pick<User, "sealedEmail" | "emailHash">): boolean =>
  !isPlain(row.sealedEmail) && row.emailHash !== null && sealedWithCurrentKey(row.sealedEmail);
