import type { SecurityEventKind } from "@prisma/client";
import { mailClient, type MailMessage } from "./mail";
import { prisma } from "./prisma";
import { SITE } from "@/site/routes";

/**
 * The mail a person gets when something happens to their sign-in that they would want to know about. The kinds below are the
 * events of the security log (lib/security-events.ts) marked "alert": a sign-in from a browser the account was not seen in, a
 * change to the second step, the passkeys or the backup codes (the recovery of a sign-in), a backup code spent, and the second
 * step locked after five wrong codes. A session that ended and the use of the data download are in the log and are not mailed:
 * the first is the person's own sign-out far more often than not, and the second is a step the person has just taken in the
 * same window.
 *
 * Each change is one mail, sent through Brevo (lib/mail.ts) to the address on the account, with the device (the browser's name
 * from its User-Agent), the place (the country and the city Cloudflare puts on the request), what to do if it was not the person
 * and a link to the log in Settings. A change that writes more than one line (an authenticator app is set up and its backup
 * codes are made) is still one mail, and so is a first set-up: the mails of a person's set-up that fall inside one window
 * (SETUP_WINDOW_MS) are collected and sent as one that says everything that was added. Every line stays in the log. A send is
 * never waited for by the action that caused it, a failed one is logged and tried once more, and a second failure is logged and
 * dropped: the log has the event either way.
 */
export const SECURITY_ALERT_KINDS = [
  "SIGN_IN_NEW_BROWSER",
  "SECOND_FACTOR_ADDED",
  "SECOND_FACTOR_REMOVED",
  "PASSKEY_ADDED",
  "PASSKEY_REMOVED",
  "BACKUP_CODES_REGENERATED",
  "BACKUP_CODE_USED",
  "SECOND_FACTOR_LOCKED",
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

type Lang = "en" | "sv";
type Words = Record<Lang, string>;

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** What happened, for a change made in TheCord's own second step (and for a new device). */
const WHAT: Record<SecurityAlertKind, Words> = {
  SIGN_IN_NEW_BROWSER: { en: "A new device signed in to your account", sv: "En ny enhet loggade in på ditt konto" },
  SECOND_FACTOR_ADDED: { en: "An authenticator app was set up for your account", sv: "En autentiseringsapp ställdes in för ditt konto" },
  SECOND_FACTOR_REMOVED: { en: "The authenticator app was removed from your account", sv: "Autentiseringsappen togs bort från ditt konto" },
  PASSKEY_ADDED: { en: "A passkey was added to your account", sv: "En passkey lades till på ditt konto" },
  PASSKEY_REMOVED: { en: "A passkey was removed from your account", sv: "En passkey togs bort från ditt konto" },
  BACKUP_CODES_REGENERATED: { en: "Backup codes were made for your account", sv: "Reservkoder skapades för ditt konto" },
  BACKUP_CODE_USED: { en: "A backup code was used on your account", sv: "En reservkod användes på ditt konto" },
  SECOND_FACTOR_LOCKED: { en: "The second step of your account was locked after five wrong codes", sv: "Andra steget på ditt konto låstes efter fem felaktiga koder" },
};

/** The same, for a change seen at Clerk, the service that signs the person in (it is not made in TheCord). */
const WHAT_AT_CLERK: Partial<Record<SecurityAlertKind, Words>> = {
  SECOND_FACTOR_ADDED: { en: "A second factor was added to your sign-in at Clerk", sv: "En andra faktor lades till på din inloggning hos Clerk" },
  SECOND_FACTOR_REMOVED: { en: "A second factor was removed from your sign-in at Clerk", sv: "En andra faktor togs bort från din inloggning hos Clerk" },
  PASSKEY_ADDED: { en: "A passkey was added to your sign-in at Clerk", sv: "En passkey lades till på din inloggning hos Clerk" },
  PASSKEY_REMOVED: { en: "A passkey was removed from your sign-in at Clerk", sv: "En passkey togs bort från din inloggning hos Clerk" },
  BACKUP_CODES_REGENERATED: { en: "Backup codes were made for your sign-in at Clerk", sv: "Reservkoder skapades för din inloggning hos Clerk" },
};

/** The kinds a person's first set-up is made of: when only these happen together they read as one set-up. */
const SETUP_KINDS: readonly SecurityAlertKind[] = ["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED", "PASSKEY_ADDED"];

const SETUP_HEADLINE: Words = { en: "Two-step sign-in was set up on your account", sv: "Tvåstegsinloggning ställdes in på ditt konto" };
const CHANGED_HEADLINE: Words = { en: "Your sign-in was changed in several ways", sv: "Din inloggning ändrades på flera sätt" };

/** What to do when it was not the person: what was added is taken away, what was removed is put back, and the sign-in itself is secured. */
const ADVICE: Record<"added" | "removed" | "access", Words> = {
  added: {
    en: "If this was you, nothing more is needed. If it was not, someone else has your sign-in: open the security log, remove the authenticator app or passkey you did not add under Two-step sign-in, make new backup codes, and change the password of the Google account you sign in with.",
    sv: "Var det du behöver du inte göra något. Var det inte du har någon annan din inloggning: öppna säkerhetsloggen, ta bort autentiseringsappen eller passkeyn du inte lagt till under Tvåstegsinloggning, skapa nya reservkoder och byt lösenord på Google-kontot du loggar in med.",
  },
  removed: {
    en: "If this was you, nothing more is needed. If it was not, someone else has your sign-in: open the security log, check what is left under Two-step sign-in and add your own again, and change the password of the Google account you sign in with.",
    sv: "Var det du behöver du inte göra något. Var det inte du har någon annan din inloggning: öppna säkerhetsloggen, se efter vad som finns kvar under Tvåstegsinloggning och lägg till dina egna igen, och byt lösenord på Google-kontot du loggar in med.",
  },
  access: {
    en: "If this was you, nothing more is needed. If it was not, someone else may have your sign-in: change the password of the Google account you sign in with, then open the security log and remove any authenticator app or passkey you did not add under Two-step sign-in.",
    sv: "Var det du behöver du inte göra något. Var det inte du kan någon annan ha din inloggning: byt lösenord på Google-kontot du loggar in med, öppna sedan säkerhetsloggen och ta bort autentiseringsappen eller passkeys du inte lagt till under Tvåstegsinloggning.",
  },
};

const adviceFor = (kinds: readonly SecurityAlertKind[]): Words => {
  if (kinds.some((kind) => kind === "SECOND_FACTOR_ADDED" || kind === "PASSKEY_ADDED" || kind === "BACKUP_CODES_REGENERATED")) return ADVICE.added;
  if (kinds.some((kind) => kind === "SECOND_FACTOR_REMOVED" || kind === "PASSKEY_REMOVED")) return ADVICE.removed;
  return ADVICE.access;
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

/** The id of the log's section on the settings page (src/site/pages/SettingsPage.tsx), where the links land. */
export const SECURITY_LOG_ANCHOR = "settings-security";

/** The log in each language: the settings page of that language, at the log. It is on the main origin, which holds sign-in and settings. */
export function securityLogLinks(env: Record<string, string | undefined> = process.env): Words {
  const main = mainOrigin(env);
  return { en: `${main}/en/settings#${SECURITY_LOG_ANCHOR}`, sv: `${main}/settings#${SECURITY_LOG_ANCHOR}` };
}

/** What the mail is about: the kinds that happened (in the order they did), where they were seen and whether it was at Clerk. */
export interface SecurityChange {
  kinds: readonly SecurityAlertKind[];
  origins: readonly RequestOrigin[];
  /** True for a change the sign-in comparison saw at Clerk; false (the default) for one made in TheCord. */
  atClerk?: boolean;
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

const wordsOf = (kind: SecurityAlertKind, atClerk: boolean | undefined): Words => (atClerk ? WHAT_AT_CLERK[kind] : undefined) ?? WHAT[kind];

/** The sentence the mail opens with, and the lines under it when more than one thing happened. */
function headline(change: SecurityChange, lang: Lang): { head: string; lines: string[] } {
  const kinds = unique(change.kinds);
  if (kinds.length === 1) return { head: wordsOf(kinds[0], change.atClerk)[lang], lines: [] };
  const head = kinds.every((kind) => SETUP_KINDS.includes(kind)) ? SETUP_HEADLINE[lang] : CHANGED_HEADLINE[lang];
  return { head, lines: kinds.map((kind) => wordsOf(kind, change.atClerk)[lang]) };
}

const UNKNOWN: Words = { en: "Unknown", sv: "Okänd" };
const LABELS = { en: { device: "Device", place: "Place", open: "Open the security log" }, sv: { device: "Enhet", place: "Plats", open: "Öppna säkerhetsloggen" } } as const;

/** The device and the place of the change: what was seen, once each, and "Unknown" when the request said nothing. */
function whereOf(origins: readonly RequestOrigin[], lang: Lang): { device: string; place: string } {
  const devices = unique(origins.map((origin) => origin.device).filter((value): value is string => Boolean(value)));
  const places = unique(origins.map((origin) => origin.place).filter((value): value is string => Boolean(value)));
  return { device: devices.join(" / ") || UNKNOWN[lang], place: places.join(" / ") || UNKNOWN[lang] };
}

/** The look of the mail: the app's charcoal and mustard in the dark, a warm paper in the light, with the system's own fonts. */
const STYLE = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
body { margin: 0; padding: 0; }
.tc-page { background-color: #f4f1ea; }
.tc-card { background-color: #ffffff; border: 1px solid #e3ddd0; }
.tc-text { color: #1b1a19; }
.tc-muted { color: #5c5448; }
.tc-rule { border-top: 1px solid #e3ddd0; }
.tc-link { color: #8a5a00; }
.tc-button { background-color: #e69f0c; color: #201c16 !important; }
@media (prefers-color-scheme: dark) {
  .tc-page { background-color: #141312 !important; }
  .tc-card { background-color: #242321 !important; border-color: #3b3935 !important; }
  .tc-text { color: #ede7dc !important; }
  .tc-muted { color: #b3aa9b !important; }
  .tc-rule { border-top-color: #3b3935 !important; }
  .tc-link { color: #f2b43a !important; }
}
@media (max-width: 480px) {
  .tc-pad { padding-left: 20px !important; padding-right: 20px !important; }
}
`;

const FONT = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** One language's part of the HTML. Everything the person reads is escaped; the link is an address this file built. */
function htmlSection(change: SecurityChange, lang: Lang, link: string): string {
  const { head, lines } = headline(change, lang);
  const where = whereOf(change.origins, lang);
  const label = LABELS[lang];
  const list = lines.length
    ? `<ul class="tc-text" style="margin:0 0 16px;padding:0 0 0 20px;font-size:15px;line-height:1.55;color:#1b1a19;">${lines.map((line) => `<li style="margin:0 0 4px;">${escapeHtml(line)}</li>`).join("")}</ul>`
    : "";
  return [
    `<h1 class="tc-text" style="margin:0 0 14px;font-size:20px;line-height:1.3;font-weight:650;color:#1b1a19;font-family:${FONT};">${escapeHtml(head)}</h1>`,
    list,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px;font-size:15px;line-height:1.5;font-family:${FONT};">`,
    `<tr><td class="tc-muted" width="72" style="width:72px;padding:0 16px 2px 0;color:#5c5448;">${label.device}</td><td class="tc-text" style="padding:0 0 2px;color:#1b1a19;">${escapeHtml(where.device)}</td></tr>`,
    `<tr><td class="tc-muted" width="72" style="width:72px;padding:0 16px 0 0;color:#5c5448;">${label.place}</td><td class="tc-text" style="padding:0;color:#1b1a19;">${escapeHtml(where.place)}</td></tr>`,
    "</table>",
    `<p class="tc-text" style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#1b1a19;text-wrap:pretty;font-family:${FONT};">${escapeHtml(adviceFor(change.kinds)[lang])}</p>`,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="tc-button" style="border-radius:8px;background-color:#e69f0c;"><a class="tc-button" href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;font-size:15px;font-weight:600;line-height:1.2;color:#201c16;text-decoration:none;border-radius:8px;font-family:${FONT};">${label.open}</a></td></tr></table>`,
  ].join("\n");
}

/**
 * The mail for one change: subject, plain text and HTML, in English and in Swedish (the account has no language of its own).
 * Each language has its own link to the log, so a Swedish reader lands on the Swedish page.
 */
export function securityMail(change: SecurityChange, to: string, env: Record<string, string | undefined> = process.env): MailMessage {
  const links = securityLogLinks(env);
  const en = headline(change, "en");
  const sv = headline(change, "sv");
  const textSection = (lang: Lang, parts: { head: string; lines: string[] }) => {
    const where = whereOf(change.origins, lang);
    return [
      `${parts.head}.`,
      ...(parts.lines.length ? ["", ...parts.lines.map((line) => `- ${line}`)] : []),
      "",
      `${LABELS[lang].device}: ${where.device}`,
      `${LABELS[lang].place}: ${where.place}`,
      "",
      adviceFor(change.kinds)[lang],
      "",
      `${LABELS[lang].open}: ${links[lang]}`,
    ];
  };
  const text = [...textSection("en", en), "", "-----", "", ...textSection("sv", sv)].join("\n");
  const html = [
    "<!DOCTYPE html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">',
    `<title>${escapeHtml(en.head)}</title><style>${STYLE}</style></head>`,
    '<body class="tc-page" style="margin:0;padding:0;background-color:#f4f1ea;">',
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(en.head)} / ${escapeHtml(sv.head)}</div>`,
    '<table role="presentation" class="tc-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f1ea;"><tr><td align="center" style="padding:28px 12px;">',
    `<table role="presentation" class="tc-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e3ddd0;border-radius:14px;"><tr><td class="tc-pad" style="padding:28px 32px 30px;font-family:${FONT};">`,
    `<p class="tc-muted" style="margin:0 0 18px;font-size:13px;letter-spacing:0.04em;font-weight:600;color:#5c5448;font-family:${FONT};">TheCord</p>`,
    htmlSection(change, "en", links.en),
    `<div class="tc-rule" style="margin:28px 0;border-top:1px solid #e3ddd0;font-size:0;line-height:0;">&nbsp;</div>`,
    `<div lang="sv">${htmlSection(change, "sv", links.sv)}</div>`,
    "</td></tr></table>",
    "</td></tr></table>",
    "</body></html>",
  ].join("\n");
  return { to, subject: `TheCord: ${en.head} / ${sv.head}`, text, html };
}

/** The wait before the one second try. A test sets it to 0. */
let retryDelayMs = 2000;
export function setMailRetryDelay(ms: number): void {
  retryDelayMs = ms;
}

/**
 * How long a person's set-up is collected into one mail: the first mail of a set-up opens the window, and whatever else is
 * mailed to the same person before it closes (the backup codes, a passkey added next) goes into that mail. A test sets it.
 */
export const SETUP_WINDOW_MS = 60_000;
let setupWindowMs = SETUP_WINDOW_MS;
export function setSetupWindow(ms: number): void {
  setupWindowMs = ms;
}

const pending = new Set<Promise<void>>();

/** Resolves when every mail queued so far has been sent or given up (a window still open is waited for): for tests, and for a clean stop. */
export async function settleMail(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

async function deliver(userId: string, change: SecurityChange): Promise<void> {
  const client = mailClient();
  if (!client) return;
  let message: MailMessage;
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, orphanedAt: true } });
    // An account with no address, or one that belongs to nobody now, is not written to
    if (!user?.email || user.orphanedAt) return;
    message = securityMail(change, user.email);
  } catch (error) {
    console.error("security mail not prepared:", change.kinds.join(","), error);
    return;
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await client.send(message);
      return;
    } catch (error) {
      console.error(`security mail not sent (try ${attempt} of 2):`, change.kinds.join(","), error instanceof Error ? error.message : "failed");
      if (attempt === 1 && retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}

/** A set-up in progress: what was collected for one person, and the timer that sends it. */
interface OpenWindow {
  kinds: SecurityAlertKind[];
  origins: RequestOrigin[];
}
const windows = new Map<string, OpenWindow>();

function run(userId: string, change: SecurityChange): Promise<void> {
  const job: Promise<void> = deliver(userId, change)
    .catch((error) => console.error("security mail failed:", change.kinds.join(","), error))
    .finally(() => pending.delete(job));
  pending.add(job);
  return job;
}

export interface QueueOptions {
  /** The change is part of a person's first set-up: the mail waits for the window to close and takes what else is mailed in it. */
  setup?: boolean;
  /** The change was seen at Clerk and not made in TheCord (the words say so). */
  atClerk?: boolean;
}

/**
 * Queues the mail for one change (one or more logged lines) and returns at once; the caller never waits for Brevo and never
 * sees a failure. Kinds that are not alerts, and an environment with no mail client, queue nothing. A change made while a
 * set-up window is open for the same person joins that window's mail.
 */
export function queueSecurityAlert(userId: string, kinds: SecurityEventKind | readonly SecurityEventKind[], origin: RequestOrigin, options: QueueOptions = {}): void {
  const alerts = ([] as readonly SecurityEventKind[]).concat(kinds).filter(isAlertKind);
  if (alerts.length === 0 || !mailClient()) return;
  const open = windows.get(userId);
  if (open && !options.atClerk) {
    open.kinds.push(...alerts);
    open.origins.push(origin);
    return;
  }
  if (options.setup && setupWindowMs > 0) {
    const window: OpenWindow = { kinds: [...alerts], origins: [origin] };
    windows.set(userId, window);
    const closed = new Promise<void>((resolve) => setTimeout(resolve, setupWindowMs)).then(() => {
      windows.delete(userId);
      return run(userId, { kinds: window.kinds, origins: window.origins });
    });
    const job: Promise<void> = closed.finally(() => pending.delete(job));
    pending.add(job);
    return;
  }
  void run(userId, { kinds: alerts, origins: [origin], atClerk: options.atClerk });
}
