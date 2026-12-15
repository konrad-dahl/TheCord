// What a notification says and when it is raised: the plain line made of a message, the two kinds of notification in both
// languages, the rule for raising one, and the old browser-only list of muted servers (now only read, to move it to the account).
import { describe, expect, it } from "vitest";
import { dictionary } from "@/i18n/dictionary";
import {
  NOTIFICATION_TEXT_LENGTH,
  directNotification,
  mentionNotification,
  notificationText,
  parseMutedServers,
  shouldNotify,
} from "@/lib/notifications";
import type { DirectMessageWire, MentionWire } from "@/lib/realtime/direct";

const names = new Map([
  ["u-alice", "Alice"],
  ["u-bob", "Bob"],
]);

describe("notificationText", () => {
  it("shows formatting as the words inside it", () => {
    expect(notificationText("**bold** and *italic* and `code` and https://example.test/x", names, "?")).toBe(
      "bold and italic and code and https://example.test/x",
    );
  });

  it("shows a mention as @Name, and an id nobody knows as the fallback", () => {
    expect(notificationText("hi <@u-alice> and <@u-nobody>", names, "Deleted user")).toBe("hi @Alice and @Deleted user");
  });

  it("shows a mention inside bold and inside a code block", () => {
    expect(notificationText("**<@u-bob>**\n```\nping <@u-alice>\n```", names, "?")).toBe("@Bob ping @Alice");
  });

  it("puts a message of several lines on one line", () => {
    expect(notificationText("one\n\n  two\t three  ", names, "?")).toBe("one two three");
  });

  it("keeps raw markup as the characters typed, since a notification is text", () => {
    expect(notificationText("<b>hi</b> <script>x</script>", names, "?")).toBe("<b>hi</b> <script>x</script>");
  });

  it("leaves a short text whole and cuts a long one to the limit with an ellipsis", () => {
    const exact = "x".repeat(NOTIFICATION_TEXT_LENGTH);
    expect(notificationText(exact, names, "?")).toBe(exact);
    const cut = notificationText(`${exact}y`, names, "?");
    expect(Array.from(cut)).toHaveLength(NOTIFICATION_TEXT_LENGTH + 1);
    expect(cut.endsWith("…")).toBe(true);
  });

  it("counts characters, so an emoji is never cut in half", () => {
    const cut = notificationText("😀".repeat(NOTIFICATION_TEXT_LENGTH + 5), names, "?");
    expect(Array.from(cut).slice(0, -1).every((c) => c === "😀")).toBe(true);
  });

  it("is empty for a message of nothing but white space", () => {
    expect(notificationText("  \n ", names, "?")).toBe("");
  });
});

const dm: DirectMessageWire = {
  id: "dm-1",
  clientId: "client-1",
  content: "Are you **free** on Thursday?",
  status: "SENT",
  sentAt: "2026-12-15T10:00:00.000Z",
  sequence: 1,
  conversationId: "conv-9",
  createdAt: "2026-12-15T10:00:00.000Z",
  editedAt: null,
  author: { id: "u-bob", name: "Bob" },
};

const mention: MentionWire = {
  reason: "mention",
  messageId: "msg-7",
  serverId: "srv-1",
  serverName: "Design crew",
  channelId: "chan-2",
  channelName: "critique",
  author: { id: "u-bob", name: "Bob" },
  text: "@Alice look at this",
};

describe("directNotification", () => {
  it("names the sender, shows the text plain and opens the conversation, in English", () => {
    expect(directNotification(dm, dictionary.en, "en")).toEqual({
      title: "Bob sent you a direct message",
      body: "Are you free on Thursday?",
      tag: "dm:dm-1",
      path: "/en/messages/conv-9",
    });
  });

  it("does the same in Swedish, with the Swedish address", () => {
    expect(directNotification(dm, dictionary.sv, "sv")).toEqual({
      title: "Bob skickade ett direktmeddelande till dig",
      body: "Are you free on Thursday?",
      tag: "dm:dm-1",
      path: "/meddelanden/conv-9",
    });
  });

  it("reads Deleted user for a sender whose account is gone", () => {
    expect(directNotification({ ...dm, author: null }, dictionary.en, "en").title).toBe("Deleted user sent you a direct message");
    expect(directNotification({ ...dm, author: null }, dictionary.sv, "sv").title).toBe("Raderad användare skickade ett direktmeddelande till dig");
  });
});

describe("mentionNotification", () => {
  it("says who mentioned you and where, and opens the channel, in English", () => {
    expect(mentionNotification(mention, dictionary.en, "en")).toEqual({
      title: "Bob mentioned you in #critique (Design crew)",
      body: "@Alice look at this",
      tag: "mention:msg-7",
      path: "/en/servers/srv-1/chan-2",
    });
  });

  it("does the same in Swedish, with the Swedish address", () => {
    expect(mentionNotification(mention, dictionary.sv, "sv")).toEqual({
      title: "Bob nämnde dig i #critique (Design crew)",
      body: "@Alice look at this",
      tag: "mention:msg-7",
      path: "/servers/srv-1/chan-2",
    });
  });

  it("says it was a reply, or just a message, when that is why the person hears it, in both languages", () => {
    expect(mentionNotification({ ...mention, reason: "reply" }, dictionary.en, "en").title).toBe("Bob replied to you in #critique (Design crew)");
    expect(mentionNotification({ ...mention, reason: "message" }, dictionary.en, "en").title).toBe("Bob wrote in #critique (Design crew)");
    expect(mentionNotification({ ...mention, reason: "reply" }, dictionary.sv, "sv").title).toBe("Bob svarade dig i #critique (Design crew)");
    expect(mentionNotification({ ...mention, reason: "message" }, dictionary.sv, "sv").title).toBe("Bob skrev i #critique (Design crew)");
  });

  it("gives a mention and a direct message different tags, so neither replaces the other", () => {
    expect(mentionNotification({ ...mention, messageId: "same" }, dictionary.en, "en").tag).not.toBe(
      directNotification({ ...dm, id: "same" }, dictionary.en, "en").tag,
    );
  });
});

describe("shouldNotify", () => {
  it("raises one when the person allowed it and the tab is in the background", () => {
    expect(shouldNotify({ permission: "granted", visibilityState: "hidden" })).toBe(true);
  });

  it("raises none while the tab is in front", () => {
    expect(shouldNotify({ permission: "granted", visibilityState: "visible" })).toBe(false);
  });

  it("raises none without the person's permission: not asked, refused, or no support", () => {
    for (const permission of ["default", "denied", undefined]) {
      expect(shouldNotify({ permission, visibilityState: "hidden" })).toBe(false);
    }
  });
});

describe("the old browser-only list of muted servers", () => {
  it("reads the array the browser stored", () => {
    expect(parseMutedServers('["a","b"]')).toEqual(["a", "b"]);
  });

  it("reads nothing, damaged text and other shapes as no server", () => {
    for (const raw of [null, "", "not json", "{}", '"a"', "42", "null"]) {
      expect(parseMutedServers(raw), String(raw)).toEqual([]);
    }
  });

  it("keeps only the ids that are text, once each", () => {
    expect(parseMutedServers('["a", 3, null, {"x":1}, "b", "a"]')).toEqual(["a", "b"]);
  });
});
