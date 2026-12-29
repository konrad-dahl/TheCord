import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { num } from "./access";
import { boundConversations } from "./direct";
import { e2eeEnabled } from "./flag";

/** The most ciphertext rows one group adds to an export, so a download stays a download. */
const INDEX_LIMIT = 5000;

/**
 * The server's part of the data export for end-to-end encrypted conversations (audit 2.2.12): what it holds about them, which is
 * metadata and ciphertext. Each conversation's group, the other person's id, and an index of its ciphertexts (the number, the epoch,
 * when it was stored, its length and its SHA-256), so the person can see what the server has and check a copy of it. The readable
 * conversations are made on the person's device (`dm.exportAll`), because only the device can open them. Empty while the switch is off.
 */
export async function encryptedConversationsExport(userId: string) {
  if (!e2eeEnabled()) return null;
  const bound = await boundConversations(userId);
  const conversations = [];
  for (const { conversationId, groupId } of bound) {
    const [conversation, group, rows] = await Promise.all([
      prisma.conversation.findUnique({ where: { id: conversationId }, select: { userOneId: true, userTwoId: true } }),
      prisma.e2eeGroup.findUnique({ where: { id: groupId } }),
      prisma.e2eeMessage.findMany({ where: { groupId }, orderBy: { seq: "asc" }, take: INDEX_LIMIT }),
    ]);
    conversations.push({
      conversationId,
      groupId,
      otherUserId: conversation ? (conversation.userOneId === userId ? conversation.userTwoId : conversation.userOneId) : null,
      epoch: group ? num(group.epoch) : null,
      messages: rows.length,
      ciphertexts: rows.map((r) => ({ seq: num(r.seq), epoch: num(r.epoch), storedAt: r.createdAt, bytes: r.ciphertext.length, sha256: createHash("sha256").update(r.ciphertext).digest("hex") })),
    });
  }
  return {
    note: "These conversations are end-to-end encrypted: the server holds ciphertext it cannot read, and this is its index. The readable text is on your devices. Only direct conversations are listed; for anything else we hold about you, write to contact@konradsystems.se.",
    conversations,
  };
}
