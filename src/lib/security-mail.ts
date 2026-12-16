import type { SecurityEventKind } from "@prisma/client";
import { mailClient, type MailMessage } from "./mail";
import { SITE } from "@/site/routes";

/**
 * The mail a person gets when something happens to their sign-in that they would want to know about. The kinds below are the
 * events of the security log (lib/security-events.ts) marked "alert": a sign-in from a browser the account was not seen in, and
 * a change to the second factor, the passkeys or the backup codes (the recovery of a sign-in). A session that ended and the use
 * of the data download are in the log and are not mailed: the first is the person's own sign-out far more often than not, and
 * the second is a step the person has just taken in the same window.
 *
 * Each event is one mail, sent through Brevo (lib/mail.ts) to the address on the account, with the device (the browser's name
 * from its User-Agent), the place (the country and the city Cloudflare puts on the request) and a link to the log in Settings.
 * A send is never waited for by the action that caused it, a failed one is logged and tried once more, and a second failure is
 * logged and dropped: the log has the event either way.
 */
export const SECURITY_ALERT_KINDS = [
  "SIGN_IN_NEW_BROWSER",
  "SECOND_FACTOR_ADDED",
  "SECOND_FACTOR_REMOVED",
  "PASSKEY_ADDED",
  "PASSKEY_REMOVED",
  "BACKUP_CODES_REGENERATED",
] as const satisfies readonly SecurityEventKind[];

export type SecurityAlertKind = (typeof SECURITY_ALERT_KINDS)[number];

export const isAlertKind = (kind: SecurityEventKind): kind is SecurityAlertKind => (SECURITY_ALERT_KINDS as readonly string[]).includes(kind);

/** Where and on what the request that showed the event came from, as short plain text (either may be unknown). */
export interface RequestOrigin {
  device: string | null;
  place: string | null;
}

const CITY_HEADER = "cf-ipcity";
const COUNTRY_HEADER = "cf-ipcountry";
const MAX_PLACE_PART = 60;

function clean(value: string | null | undefined): string | null {
  if (!value) return null;
  let text = value;
  try {
    text = decodeURIComponent(value);
  } catch {
    // not percent-encoded: used as it came
  }
  // Control characters and markup never reach a mail; what is left is cut short
  text = text.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_PLACE_PART);
  return text || null;
}

/**
 * The place of a request as "City, CC": Cloudflare's `CF-IPCountry` (always set; XX is unknown and T1 is Tor) and `CF-IPCity`
 * (set when the zone's "Add visitor location headers" is on; it is a Cloudflare setting and not a Clerk one). Nothing else of
 * the address is read, and the address itself is never kept. Null when neither says anything.
 */
export function requestPlace(headers: Pick<Headers, "get">): string | null {
  const country = clean(headers.get(COUNTRY_HEADER))?.toUpperCase() ?? null;
  const city = clean(headers.get(CITY_HEADER));
  const code = country && country !== "XX" && country !== "T1" ? country : null;
  if (city && code) return `${city}, ${code}`;
  return city ?? code;
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const WHAT: Record<SecurityAlertKind, { en: string; sv: string }> = {
  SIGN_IN_NEW_BROWSER: { en: "A new device signed in to your account", sv: "En ny enhet loggade in på ditt konto" },
  SECOND_FACTOR_ADDED: { en: "A second factor was added to your account", sv: "En andra faktor lades till på ditt konto" },
  SECOND_FACTOR_REMOVED: { en: "A second factor was removed from your account", sv: "En andra faktor togs bort från ditt konto" },
  PASSKEY_ADDED: { en: "A passkey was added to your account", sv: "En passkey lades till på ditt konto" },
  PASSKEY_REMOVED: { en: "A passkey was removed from your account", sv: "En passkey togs bort från ditt konto" },
  BACKUP_CODES_REGENERATED: { en: "Backup codes were made for your account", sv: "Reservkoder skapades för ditt konto" },
};

/** The origin the links point at: MAIN_ORIGIN when set, else the site's address. */
function mainOrigin(env: Record<string, string | undefined>): string {
  try {
    const url = new URL(env.MAIN_ORIGIN?.trim() ?? "");
    if (/^https?:$/.test(url.protocol)) return url.origin;
  } catch {
    // unset or not an address
  }
  return SITE;
}

/** The mail for one event: subject, plain text and HTML, in English and in Swedish (the account has no language of its own). */
export function securityMail(kind: SecurityAlertKind, to: string, origin: RequestOrigin, env: Record<string, string | undefined> = process.env): MailMessage {
  const main = mainOrigin(env);
  const links = { en: `${main}/en/settings`, sv: `${main}/settings` };
  const device = origin.device ?? "Unknown";
  const place = origin.place ?? "Unknown";
  const text = [
    `${WHAT[kind].en}.`,
    "",
    `Device: ${device}`,
    `Place: ${place}`,
    "",
    `If this was you, nothing more is needed. If it was not, open your security log and sign out of every session: ${links.en}`,
    "",
    "-----",
    "",
    `${WHAT[kind].sv}.`,
    "",
    `Enhet: ${origin.device ?? "Okänd"}`,
    `Plats: ${origin.place ?? "Okänd"}`,
    "",
    `Var det du behöver du inte göra något. Var det inte du, öppna din säkerhetslogg och logga ut alla sessioner: ${links.sv}`,
  ].join("\n");
  const html = [
    `<p><strong>${escapeHtml(WHAT[kind].en)}.</strong></p>`,
    `<p>Device: ${escapeHtml(device)}<br>Place: ${escapeHtml(place)}</p>`,
    `<p>If this was you, nothing more is needed. If it was not, <a href="${escapeHtml(links.en)}">open your security log</a> and sign out of every session.</p>`,
    "<hr>",
    `<p><strong>${escapeHtml(WHAT[kind].sv)}.</strong></p>`,
    `<p>Enhet: ${escapeHtml(origin.device ?? "Okänd")}<br>Plats: ${escapeHtml(origin.place ?? "Okänd")}</p>`,
    `<p>Var det du behöver du inte göra något. Var det inte du, <a href="${escapeHtml(links.sv)}">öppna din säkerhetslogg</a> och logga ut alla sessioner.</p>`,
  ].join("\n");
  return { to, subject: `TheCord: ${WHAT[kind].en} / ${WHAT[kind].sv}`, text, html };
}

/** The wait before the one second try. A test sets it to 0. */
let retryDelayMs = 2000;
export function setMailRetryDelay(ms: number): void {
  retryDelayMs = ms;
}

const pending = new Set<Promise<void>>();

/** Resolves when every mail queued so far has been sent or given up: for tests, and for a clean stop. */
export async function settleMail(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

async function deliver(userId: string, kind: SecurityAlertKind, origin: RequestOrigin): Promise<void> {
  const client = mailClient();
  if (!client) return;
  let message: MailMessage;
  try {
    const { prisma } = await import("./prisma");
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, orphanedAt: true } });
    // An account with no address, or one that belongs to nobody now, is not written to
    if (!user?.email || user.orphanedAt) return;
    message = securityMail(kind, user.email, origin);
  } catch (error) {
    console.error("security mail not prepared:", kind, error);
    return;
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await client.send(message);
      return;
    } catch (error) {
      console.error(`security mail not sent (try ${attempt} of 2):`, kind, error instanceof Error ? error.message : "failed");
      if (attempt === 1 && retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}

/**
 * Queues the mail for one logged event and returns at once; the caller never waits for Brevo and never sees a failure. Kinds
 * that are not alerts, and an environment with no mail client, queue nothing.
 */
export function queueSecurityAlert(userId: string, kind: SecurityEventKind, origin: RequestOrigin): void {
  if (!isAlertKind(kind) || !mailClient()) return;
  const job: Promise<void> = deliver(userId, kind, origin)
    .catch((error) => console.error("security mail failed:", kind, error))
    .finally(() => pending.delete(job));
  pending.add(job);
}
