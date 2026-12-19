/**
 * The alert for a message in an encrypted conversation (audit 2.2.12): the same two words whoever wrote and whatever it said. The
 * server cannot build a line with a name or an excerpt in it (it has neither), and a device that could would put the text on a
 * lock screen, so the alert is generic by design. The page shows it for an `e2ee.message` event while the conversation is not in
 * view, and the person opens the conversation to read.
 */
import { NOTICE_TEXT as TEXT, type NoticeLanguage } from "../content-free-notice";
export type { NoticeLanguage };

export interface Notice {
  title: string;
  body: string;
  /** One alert replaces the last for the same conversation, so a run of messages is one line, not many. */
  tag: string;
}

/** Takes the event only for its group, which is all it says; nothing else of it is read. */
export function contentFreeNotice(event: { groupId: string }, language: NoticeLanguage = "en"): Notice {
  return { ...TEXT[language], tag: `e2ee:${event.groupId}` };
}
