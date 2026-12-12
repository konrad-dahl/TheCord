// What a person pastes to join a server: the invite link they were sent, in either language, or the code at its end.
// The code is what the invite page looks up; whether it belongs to a server is that page's answer.

// Codes are nanoid(10) over A-Z a-z 0-9 _ - (src/app/api/servers/route.ts); the range leaves room for another length.
const CODE = /^[A-Za-z0-9_-]{6,64}$/;

/** The invite code in a pasted link or code, or null when the text is neither. */
export function inviteCodeFrom(input: string): string | null {
  const text = input.trim();
  const fromLink = /\/invite\/([^/?#\s]+)/.exec(text)?.[1];
  const code = fromLink ?? text;
  return CODE.test(code) ? code : null;
}
