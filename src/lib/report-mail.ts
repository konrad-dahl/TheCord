import { mailClient, type MailMessage } from "./mail";
import { emailOf } from "./address";
import { prisma } from "./prisma";
import { mainOrigin } from "./security-mail";
import { siteOwnerClerkIds } from "./site-owner";
import { takeStoredRate } from "./stored-limits";
import type { RateRule } from "./limits";
import { pathTo } from "@/site/routes";

/**
 * The mail that tells the person who runs the site that a report waits for them. It says that and where to read it, and nothing of the report:
 * no name, no server, no reason. It holds no link, for the reason in security-mail.ts. Whoever the report is about gets none, also when they
 * run the site: they are not told of a report about themselves.
 *
 * At most one an hour goes out, counted in the database. A report that comes while the hour runs is told when it is over, if one still waits by then;
 * that wait is in this process, so a restart forgets it, and the next report is told as usual.
 */
export const REPORT_MAIL_RATE: RateRule = { max: 1, windowMs: 60 * 60_000 };

export function reportMail(to: string, env: Record<string, string | undefined> = process.env): MailMessage {
  const main = mainOrigin(env).replace(/^https?:\/\//, "");
  const en = ["A report waits for you in TheCord.", `Open TheCord yourself and read it at ${main}${pathTo("en", "siteReports")}`];
  const sv = ["En rapport väntar på dig i TheCord.", `Öppna TheCord själv och läs den på ${main}${pathTo("sv", "siteReports")}`];
  const html = (lines: string[], lang: string) => `<div lang="${lang}">${lines.map((line) => `<p>${line}</p>`).join("")}</div>`;
  return {
    to,
    subject: "TheCord: A report waits for you / En rapport väntar på dig",
    text: [...en, "", "-----", "", ...sv].join("\n"),
    html: `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>TheCord</title></head><body>${html(en, "en")}<hr>${html(sv, "sv")}</body></html>`,
  };
}

const pending = new Set<Promise<void>>();
/** The people who are told when their hour is over, with the timer that does it. */
const later = new Map<string, ReturnType<typeof setTimeout>>();

/** Resolves when every mail begun so far has been sent or given up: for tests. */
export async function settleReportMail(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
/** Forgets the mails that wait for their hour: for tests. */
export function resetReportMail(): void {
  for (const timer of later.values()) clearTimeout(timer);
  later.clear();
}

/** Whether a report that is not handled waits for this person, one about themselves left out. */
async function stillWaits(userId: string): Promise<boolean> {
  const { loadQueue } = await import("./reports");
  return (await loadQueue({ serverId: null }, userId, false)).length > 0;
}

async function tell(person: { id: string; email: string }): Promise<void> {
  const client = mailClient();
  if (!client) return;
  const slot = await takeStoredRate("report-mail", person.id, REPORT_MAIL_RATE);
  if (!slot.ok) {
    if (later.has(person.id)) return;
    const timer = setTimeout(() => {
      later.delete(person.id);
      begin(async () => {
        if (await stillWaits(person.id)) await tell(person);
      });
    }, slot.retryAfterMs + 1000);
    timer.unref?.();
    later.set(person.id, timer);
    return;
  }
  const message = reportMail(person.email);
  // A failed send is tried once more, as the security mails are
  await client.send(message).catch(() => client.send(message));
}

function begin(work: () => Promise<void>): void {
  const job: Promise<void> = work()
    .catch((error) => console.error("report mail not sent:", error instanceof Error ? error.message : "failed"))
    .finally(() => pending.delete(job));
  pending.add(job);
}

/**
 * Tells the site's owner that a report has landed with them. Returns at once: whoever filed the report never waits for the mail and never
 * sees it fail. `aboutUserId` is the reported person.
 */
export function announceReport(aboutUserId: string | null): void {
  const clerkIds = siteOwnerClerkIds();
  if (clerkIds.length === 0 || !mailClient()) return;
  begin(async () => {
    const owners = await prisma.user.findMany({ where: { clerkId: { in: clerkIds }, orphanedAt: null }, select: { id: true, sealedEmail: true } });
    for (const owner of owners) if (owner.sealedEmail && owner.id !== aboutUserId) await tell({ id: owner.id, email: emailOf(owner) });
  });
}
