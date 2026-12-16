/**
 * The one way TheCord sends mail: Brevo's transactional API (https://api.brevo.com/v3/smtp/email), a single HTTPS POST with
 * the key in the `api-key` header. No client library is installed for it; `fetch` is enough, and the whole of the client is
 * this file. Brevo is a processor of the address and the text of each mail (the privacy page says so).
 *
 * The key is read from the environment and is never in the repository:
 *   BREVO_API_KEY     the key; with it unset nothing is sent and nothing else changes
 *   MAIL_FROM         the sender's address (a sender Brevo has verified); default security@thecord.konradsystems.se
 *   MAIL_FROM_NAME    the sender's name; default "TheCord"
 *   BREVO_API_URL     the endpoint, for a proxy or a test; default Brevo's
 */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** What the rest of the app sees of a mail service: one call that rejects when the mail was not accepted. */
export interface MailClient {
  send(message: MailMessage): Promise<void>;
}

const DEFAULT_URL = "https://api.brevo.com/v3/smtp/email";
const DEFAULT_FROM = "security@thecord.konradsystems.se";
const DEFAULT_FROM_NAME = "TheCord";
const SEND_TIMEOUT_MS = 10_000;

type Env = Record<string, string | undefined>;

/** The Brevo client for this environment, or null when no key is set (mail is off). */
export function brevoClient(env: Env = process.env, fetcher: typeof fetch = fetch): MailClient | null {
  const key = env.BREVO_API_KEY?.trim();
  if (!key) return null;
  const url = env.BREVO_API_URL?.trim() || DEFAULT_URL;
  const sender = { email: env.MAIL_FROM?.trim() || DEFAULT_FROM, name: env.MAIL_FROM_NAME?.trim() || DEFAULT_FROM_NAME };
  return {
    async send(message) {
      const response = await fetcher(url, {
        method: "POST",
        headers: { "api-key": key, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          sender,
          to: [{ email: message.to }],
          subject: message.subject,
          textContent: message.text,
          htmlContent: message.html,
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!response.ok) {
        // The status only: the answer's body can echo the address, and the key is never written anywhere
        throw new Error(`Brevo answered ${response.status}`);
      }
    },
  };
}

let override: MailClient | null | undefined;

/** Replaces the mail client (a test's fake); with no argument the environment's own comes back. */
export function setMailClient(client?: MailClient | null): void {
  override = client;
}

/** The client in use: a test's, else Brevo's from the environment, else null. */
export function mailClient(): MailClient | null {
  return override !== undefined ? override : brevoClient();
}
