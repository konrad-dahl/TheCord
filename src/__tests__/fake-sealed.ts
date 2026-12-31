// What the workspace is handed for an encrypted server (components/chat/sealed.ts), over messages a test holds in memory: the device
// itself, its groups and its keys are in the e2ee tests. `arrive()` is the device saying that it took in something new.
import { vi } from "vitest";
import type { ClientMessage } from "@/components/chat/ChatContainer";
import type { SearchHit } from "@/components/chat/MessageSearch";
import type { SealedServer, SealedUnread } from "@/components/chat/sealed";

export type HeldMessage = Partial<ClientMessage> & Pick<ClientMessage, "id" | "content" | "channelId">;

/** A message as the device hands it to the list; `sequence` is its number in the group and places it in time. */
export function held(id: string, channelId: string, content: string, sequence = 1, over: Partial<ClientMessage> = {}): ClientMessage {
  const at = new Date(Date.UTC(2026, 11, 14, 10, sequence)).toISOString();
  return { id, clientId: id, content, sentAt: at, sequence, status: "SENT", serverId: "s1", channelId, createdAt: at, member: null, author: null, reactions: [], attachments: [], ...over };
}

export function fakeSealed(start: Record<string, ClientMessage[]> = {}) {
  const messages: Record<string, ClientMessage[]> = { ...start };
  const unread: Record<string, SealedUnread> = {};
  const listeners = new Set<() => void>();
  const none = async (): Promise<never> => {
    throw new Error("not in this test");
  };
  const sealed = {
    gate: null as SealedServer["gate"],
    stopped: null as string | null,
    notice: null,
    voice: { key: none } as unknown as SealedServer["voice"],
    channels: {
      send: vi.fn<SealedServer["channels"]["send"]>(none),
      edit: vi.fn<SealedServer["channels"]["edit"]>(none),
      remove: vi.fn<SealedServer["channels"]["remove"]>(async () => undefined),
      react: vi.fn<SealedServer["channels"]["react"]>(async () => undefined),
      older: vi.fn<SealedServer["channels"]["older"]>(async () => []),
      upload: vi.fn<SealedServer["channels"]["upload"]>(() => ({ promise: none(), abort: () => undefined })),
      openFile: vi.fn<SealedServer["channels"]["openFile"]>(none),
    },
    page: vi.fn<SealedServer["page"]>(async (channelId) => ({ messages: [...(messages[channelId] ?? [])], hasOlder: false })),
    unread: vi.fn<SealedServer["unread"]>(async () => ({ ...unread })),
    markRead: vi.fn<SealedServer["markRead"]>(async (channelId) => {
      delete unread[channelId];
    }),
    search: vi.fn<SealedServer["search"]>(async () => ({ results: [] as SearchHit[], nextCursor: null })),
    sync: vi.fn<SealedServer["sync"]>(),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  } satisfies SealedServer;
  return {
    sealed,
    messages,
    unread,
    arrive: () => {
      for (const listener of [...listeners]) listener();
    },
    /** The next read of a channel waits until the answer's `resolve` is called. */
    slowPage(channelId: string) {
      const slow = { resolve: () => {} };
      const wait = new Promise<void>((resolve) => (slow.resolve = resolve));
      const real = sealed.page.getMockImplementation()!;
      sealed.page.mockImplementation(async (id, around) => {
        if (id === channelId) await wait;
        return real(id, around);
      });
      return slow;
    },
  };
}
