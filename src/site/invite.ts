// What a person pastes to join a server: the invite link they were sent, in either language, or the secret at its end. The
// link of today is /invite#<secret>: the secret is in the fragment, which a browser never sends to a server, so an access log
// holds none of it. The first kind of link, /invite/<code> with the code in the path, is read too (it still works for one release,
// as a link that expires, and sends the visitor on to the new form).
import type { Lang } from "../i18n/dictionary";
import { pathTo } from "./routes";

// Secrets are nanoid over A-Z a-z 0-9 _ - (src/lib/invites.ts); the range takes the codes of the first kind (10) and the new (24).
// A link of a server whose name is sealed has the key of its card after the secret, `<token>.<key>` (src/lib/e2ee/invite.ts), and both go along.
const CODE = /^[A-Za-z0-9_-]{6,64}(?:\.[A-Za-z0-9_-]{43})?$/;

/** The secret in a pasted link or code, or null when the text is neither. */
export function inviteCodeFrom(input: string): string | null {
  const text = input.trim();
  const fromFragment = /\/invite\/?#([^/?#\s]+)/.exec(text)?.[1];
  const fromPath = /\/invite\/([^/?#\s]+)/.exec(text)?.[1];
  const code = fromFragment ?? fromPath ?? text;
  return CODE.test(code) ? code : null;
}

/** The link to share for a secret: the address of the invite page in a language, with the secret in the fragment. */
export function inviteLink(origin: string, lang: Lang, secret: string): string {
  return `${origin}${pathTo(lang, "invite")}#${secret}`;
}
