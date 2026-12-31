import type { E2eeClient } from "@/lib/e2ee/client";
import type { MessageView } from "@/lib/e2ee/dm";

/**
 * A device that is ready, for the tests of the screens around a conversation (the panels, the person's menu): what `useE2ee` answers
 * once it is open. It holds the messages it is given, counts as unread what `unread` says (by conversation) and sends nothing anywhere. The conversation on a real device is in
 * e2ee-direct-screens.test.tsx.
 */
export function readyDevice(messages: { id: string; from: string; text: string }[] = [], unread: () => Record<string, number> = () => ({})) {
  const views = messages.map((m, i): MessageView => ({ ...m, mine: false, seq: i + 1, at: Date.UTC(2026, 11, 15, 10, i), edited: false, replyTo: null, files: [], reactions: [] }));
  const nothing = async () => undefined;
  const client = {
    state: "ready",
    contact: async (userId: string) => ({ userId, identityKey: "key", status: "unchanged", verified: true, deferred: false, safetyNumber: "", qr: "" }),
    dm: {
      syncDevices: nothing,
      receiveMarkers: nothing,
      markRead: nothing,
      conversations: async () => Object.entries(unread()).map(([conversationId, total]) => ({ conversationId, unread: { exact: total, pending: 0, total }, last: null, joined: true })),
      open: async () => ({ joined: true }),
      receive: async () => ({ messages: views, rejected: 0 }),
      messages: async () => views,
    },
  };
  return { kind: "open" as const, client: client as unknown as E2eeClient };
}
