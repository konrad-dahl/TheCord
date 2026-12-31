// What the screens make of a message the device opened in a direct conversation, and the parts of an encrypted upload that channels and
// conversations share: a stopped upload, and the server's words in a refusal.
import { afterEach, describe, expect, it, vi } from "vitest";
import { toClientMessage, type Conversation } from "@/components/direct/EncryptedDirectWorkspace";
import { fileRefs, sealedUpload, serverWords, shownError } from "@/components/chat/sealedAttachments";
import { UploadAborted } from "@/components/chat/useAttachments";
import { ApiError } from "@/lib/e2ee/api";
import type { MessageView } from "@/lib/e2ee/dm";

vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/meddelanden" }));

const me = { id: "u-me", name: "Me", avatarId: null };
const bob = { id: "u-bob", name: "Bob", avatarId: null };
const conversation = (change: Partial<Conversation> = {}): Conversation => ({ id: "c1", viewer: me, other: bob, gone: "Deleted user", authors: new Map([["m0", me.id]]), ...change });
const view = (change: Partial<MessageView> = {}): MessageView => ({ id: "m1", from: bob.id, mine: false, seq: 4, at: Date.UTC(2026, 11, 31), text: "hello", edited: false, replyTo: null, files: [], reactions: [], ...change });

describe("a message of a direct conversation as the list draws it", () => {
  it("names the author of the quoted message", () => {
    const message = toClientMessage(view({ replyTo: { id: "m0", excerpt: "shall we" } }), conversation());
    expect(message).toMatchObject({ replyToId: "m0", replyTo: { id: "m0", excerpt: "shall we", author: me }, replyToDeleted: false });
  });

  it("drops the words of a quoted message the device does not hold", () => {
    const message = toClientMessage(view({ replyTo: { id: "gone", excerpt: "secret" } }), conversation());
    expect(message).toMatchObject({ replyToId: null, replyTo: null, replyToDeleted: true });
    expect(JSON.stringify(message)).not.toContain("secret");
    expect(toClientMessage(view(), conversation()).replyToDeleted).toBe(false);
  });

  it("says whose each reaction is", () => {
    const reactions = [
      { emoji: "👍", count: 2, mine: true },
      { emoji: "🎉", count: 1, mine: true },
      { emoji: "👀", count: 1, mine: false },
    ];
    expect(toClientMessage(view({ reactions }), conversation()).reactions).toEqual([
      { emoji: "👍", count: 2, users: [me, bob] },
      { emoji: "🎉", count: 1, users: [me] },
      { emoji: "👀", count: 1, users: [bob] },
    ]);
    const [, , left] = toClientMessage(view({ reactions }), conversation({ other: null })).reactions!;
    expect(left.users).toEqual([{ id: "", name: "Deleted user", avatarId: null }]);
  });

  it("points each file at its place in the message", () => {
    const files = [{ index: 0, name: "a.png", type: "image/png", size: 3 }, { index: 1, name: "b.txt", type: "text/plain", size: 5 }];
    expect(toClientMessage(view({ files }), conversation()).attachments).toEqual([
      { id: "m1:0", name: "a.png", type: "image/png", size: 3, sealed: { messageId: "m1", index: 0 } },
      { id: "m1:1", name: "b.txt", type: "text/plain", size: 5, sealed: { messageId: "m1", index: 1 } },
    ]);
  });
});

describe("an encrypted upload", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const ref = { id: "file-1", name: "a.txt", type: "text/plain", size: 3, key: "k" };
  const file = () => new File(["abc"], "a.txt", { type: "text/plain" });

  it("answers what the message needs to name the file", async () => {
    const progress: number[] = [];
    const attachment = await sealedUpload(file(), (p) => progress.push(p), async (data) => {
      expect(new TextDecoder().decode(data)).toBe("abc");
      return ref;
    }).promise;
    expect(progress).toEqual([0.2, 1]);
    expect(fileRefs([attachment])).toEqual([ref]);
  });

  it("never reaches the device when it is stopped first", async () => {
    const attach = vi.fn(async () => ref);
    const upload = sealedUpload(file(), () => {}, attach);
    upload.abort();
    await expect(upload.promise).rejects.toBeInstanceOf(UploadAborted);
    expect(attach).not.toHaveBeenCalled();
  });

  it("is deleted from the server when it is stopped on its way", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    let stored: (answer: typeof ref) => void = () => {};
    const attach = vi.fn(() => new Promise<typeof ref>((resolve) => (stored = resolve)));
    const upload = sealedUpload(file(), () => {}, attach);
    await vi.waitFor(() => expect(attach).toHaveBeenCalled());
    upload.abort();
    stored(ref);
    await expect(upload.promise).rejects.toBeInstanceOf(UploadAborted);
    expect(fetchMock).toHaveBeenCalledWith("/api/attachments/file-1", expect.objectContaining({ method: "DELETE" }));
  });

  it("fails with the server's own words, which the page translates", async () => {
    const refusal = new ApiError(413, { error: "The file is larger than 25 MB" }, "POST attachments");
    await expect(sealedUpload(file(), () => {}, () => Promise.reject(refusal)).promise).rejects.toThrow(/^The file is larger than 25 MB$/);
    expect(serverWords(new ApiError(500, {}, "POST attachments"))).toBeNull();
    expect(serverWords(new Error("POST attachments: 413 no"))).toBeNull();
  });

  it("shows a person the server's words or nothing, never the request, a number or the browser's own error", () => {
    const words = "You are doing that too fast. Try again in a moment";
    expect(shownError(new ApiError(429, { error: words }, "POST /groups/g1/messages"))).toBe(words);
    expect(shownError(new ApiError(500, {}, "POST /groups/g1/messages"))).toBeNull();
    expect(shownError(new TypeError("Failed to fetch"))).toBeNull();
    expect(shownError(new Error("The message could not be sent. Try again."))).toBe("The message could not be sent. Try again.");
    expect(shownError(undefined)).toBeNull();
  });
});
