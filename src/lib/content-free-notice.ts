/**
 * The two words of the alert for a message in an encrypted conversation or channel, in both languages: the same for every person and
 * every message. They are here, apart from the browser package, because the server puts them in a Web Push and the page shows them
 * for a stream event, and neither may differ from the other.
 */
export type NoticeLanguage = "en" | "sv";

export const NOTICE_TEXT: Record<NoticeLanguage, { title: string; body: string }> = {
  en: { title: "TheCord", body: "You have a new message" },
  sv: { title: "TheCord", body: "Du har ett nytt meddelande" },
};
