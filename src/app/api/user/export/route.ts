import { NextRequest, NextResponse } from "next/server";
import { getVerifiedUser } from "@/lib/auth";
import { requireFreshProof } from "@/lib/second-factor/gate";
import { prisma } from "@/lib/prisma";
import { SEALED_CHANNEL_TEXT, SEALED_SERVER_TEXT } from "@/lib/sealed-names";
import { PUBLIC_USER_SELECT, toPublicUser } from "@/lib/public-user";
import { attachmentUrl } from "@/lib/attachments";
import { pictureUrl } from "@/lib/pictures";
import { readableChannelIds } from "@/lib/channel-access";
import { EXPORT_RATE } from "@/lib/limits";
import { storedRateRefusal } from "@/lib/stored-limits";
import { listSecurityEvents, recordSecurityEvent } from "@/lib/security-events";
import { encryptedConversationsExport } from "@/lib/e2ee-server/export";

/**
 * GET /api/user/export
 * GDPR Compliance: Export all user data. A person may export EXPORT_RATE times in a window (lib/limits.ts, counted in the
 * database); the next answers 429 with `Retry-After`.
 * It holds no message: the server has ciphertext only. The readable conversations are exported on the person's device, and
 * `encryptedConversations` is the server's index of the ciphertexts.
 * The file holds the person's own email address and nobody else's: other members of the person's servers
 * appear only as counts. It carries the person's old read markers (the channel, with the time they had read up to while the server
 * could read the messages; none is written any more), the encrypted files the person
 * uploaded (the size and time, where it went and a path to download the ciphertext while signed in; the name and the type are in
 * the message, which the server cannot read, and a file another person uploaded is not listed), the profile picture (its id, type, size and a path to
 * download it while signed in) and, for each server the person owns, its description and its icon in the same form, the
 * version of the terms the person accepted and when
 * (null before they accept), the moderation that concerns the person (the bans and time-outs they are under, and the
 * actions they took or that were taken on them, with the server, the action, the reason and the time, and no name or
 * address of the other person; and each time the account was suspended or restored, with the reason), a private channel the person does not read (they were taken off it) left out of the read
 * markers and not named over their own files, the people
 * the person has blocked (their display names and when) and the reports the person filed (the reason, their line, what kind
 * of thing was reported, the server and the time, and whether it is handled; never who or what was reported, and never a
 * report about the person, which they do not read), the person's own security log (the kind, a short line and the time of each
 * event of the last 12 months: a sign-in from a new browser, a second factor or a passkey added or removed, backup codes made, a
 * session ended, a step-up used; no id of a browser and no address), the person's devices for end-to-end encryption (the id, when
 * it was added and when it was removed), their passkeys (the name and when it was added and last used; no key), the addresses
 * push alerts are sent to (not the keys that encrypt them) and the invites the person made (the server, the times and the uses;
 * not the token, which still lets people in while the invite lasts), and stays open to a person who has not accepted the current terms: it reads the user with getVerifiedUser (the second factor still applies). It is open to a person who is suspended, or whom the closed beta turned away, too (`ownData`).
 *
 * The file says much about the person, so it asks what the deletions ask: a proof of the second factor younger than
 * ten minutes (403 `reverification_required`, which the client answers with its prompt and a retry), and no impersonated
 * session (403 `impersonation_refused`).
 */
/**
 * A server's or a channel's name in the file. One on end-to-end encryption holds its row's own id in the `name` column and its real name
 * sealed under a key only the members' devices have, so the file carries a placeholder and never the id.
 */
const serverText = (server: { name: string; nameSealed?: Uint8Array | null }) => (server.nameSealed ? SEALED_SERVER_TEXT : server.name);
const channelText = (channel: { name: string; nameSealed?: Uint8Array | null }) => (channel.nameSealed ? SEALED_CHANNEL_TEXT : channel.name);

export async function GET(request: NextRequest) {
  const { user, refusal } = await getVerifiedUser(request.headers, { ownData: true });
  if (refusal) return refusal;

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Ahead of the rate count, so the request sent again after the prompt is the only one of the two that counts
  const stale = await requireFreshProof(user, request.headers);
  if (stale) return stale;

  // Counted before the database is read: an export reads a lot
  const tooMany = await storedRateRefusal("export", user.id, EXPORT_RATE);
  if (tooMany) return tooMany;

  try {
    // The person's security log says when a fresh proof was used to take the data
    await recordSecurityEvent(user.id, "STEP_UP_USED", { detail: "export" });

    // Fetch all user data
    const userData = await prisma.user.findUnique({
      where: { id: user.id },
      include: {
        memberships: {
          include: {
            server: {
              select: {
                id: true,
                name: true,
                nameSealed: true,
                createdAt: true,
              },
            },
            notifications: {
              select: { level: true, channelId: true, channel: { select: { name: true, nameSealed: true } } },
            },
            reads: {
              select: { lastReadAt: true, channelId: true, channel: { select: { name: true, nameSealed: true } } },
              orderBy: { lastReadAt: "asc" },
            },
          },
        },
        servers: { include: { _count: { select: { members: true } } } },
        suspensionEntries: { select: { action: true, reason: true, until: true, createdAt: true }, orderBy: { createdAt: "asc" } },
      },
    });

    if (!userData) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    // The files the person uploaded, in channels and in conversations, sent or still waiting in a composer. Only the
    // person's own: a file another person uploaded is that person's to export, and the other participant of a
    // conversation appears as a display name.
    const attachments = await prisma.attachment.findMany({
      where: { uploaderId: user.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        size: true,
        createdAt: true,
        e2eeSentAt: true,
        conversationId: true,
        channelId: true,
        channel: { select: { name: true, nameSealed: true, server: { select: { id: true, name: true, nameSealed: true } } } },
        conversation: {
          select: { userOneId: true, userOne: { select: PUBLIC_USER_SELECT }, userTwo: { select: PUBLIC_USER_SELECT } },
        },
      },
    });

    // The channels the person reads. A private channel they are not on (they were taken off it, or lost the role that read
    // every channel) is not in the export by name: not as a read marker, and not as the name over their own files.
    const readable = new Set(
      (await Promise.all(userData.memberships.map((m) => readableChannelIds(user.id, m.server.id)))).flat(),
    );
    const channelNameIfReadable = (channelId: string | null, name: string | undefined) =>
      channelId !== null && name !== undefined && readable.has(channelId) ? name : null;
    // The moderation that concerns the person: what was done to them and what they did. The other person in an entry is not
    // named: the person reads what was said to them and by which action, not who the moderator was.
    const [bans, timeouts, moderationActions] = await Promise.all([
      prisma.ban.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "asc" },
        select: { role: true, reason: true, createdAt: true, server: { select: { id: true, name: true, nameSealed: true } } },
      }),
      prisma.timeout.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "asc" },
        select: { until: true, reason: true, createdAt: true, server: { select: { id: true, name: true, nameSealed: true } } },
      }),
      prisma.auditEntry.findMany({
        where: { OR: [{ actorId: user.id }, { targetId: user.id }] },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          action: true,
          reason: true,
          durationSeconds: true,
          role: true,
          createdAt: true,
          actorId: true,
          targetId: true,
          server: { select: { id: true, name: true, nameSealed: true } },
        },
      }),
    ]);

    // What the person did to keep others away: the people they blocked, and the reports they filed. A report about the person
    // is not here: the reported person reads no report.
    const [blocksMade, reportsFiled] = await Promise.all([
      prisma.userBlock.findMany({
        where: { blockerId: user.id },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true, blocked: { select: { name: true } } },
      }),
      prisma.report.findMany({
        where: { reporterId: user.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          reason: true,
          note: true,
          createdAt: true,
          handledAt: true,
          e2eeMessageId: true,
          server: { select: { id: true, name: true, nameSealed: true } },
        },
      }),
    ]);

    // What the account holds beside its words: the devices, passkeys and push addresses of the person, and the invites they made
    const [devices, passkeys, pushSubscriptions, invites] = await Promise.all([
      prisma.e2eeDevice.findMany({
        where: { userId: user.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, createdAt: true, revokedAt: true },
      }),
      prisma.passkey.findMany({
        where: { userId: user.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { name: true, createdAt: true, lastUsedAt: true },
      }),
      prisma.pushSubscription.findMany({
        where: { userId: user.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { endpoint: true, language: true, createdAt: true },
      }),
      prisma.invite.findMany({
        where: { createdById: user.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { createdAt: true, expiresAt: true, maxUses: true, uses: true, revokedAt: true, server: { select: { id: true, name: true, nameSealed: true } } },
      }),
    ]);

    const securityLog = await listSecurityEvents(user.id);
    const encrypted = await encryptedConversationsExport(user.id);

    // Format export data
    const exportData = {
      exportDate: new Date().toISOString(),
      exportType: "GDPR Data Export",
      user: {
        id: userData.id,
        email: user.email,
        name: userData.name,
        createdAt: userData.createdAt,
        termsVersion: userData.termsVersion,
        termsAcceptedAt: userData.termsAcceptedAt,
        // The profile picture the person set; the bytes are fetched from downloadPath while signed in. Null for none.
        profilePicture:
          userData.avatarId && userData.avatarType && userData.avatarSize
            ? { id: userData.avatarId, contentType: userData.avatarType, size: userData.avatarSize, downloadPath: pictureUrl(userData.avatarId) }
            : null,
      },
      memberships: userData.memberships.map((m) => ({
        serverId: m.server.id,
        serverName: serverText(m.server),
        role: m.role,
        joinedAt: m.createdAt,
      })),
      ownedServers: userData.servers.map((s) => ({
        id: s.id,
        name: serverText(s),
        isRestricted: s.isRestricted,
        description: s.description,
        icon:
          s.iconId && s.iconType && s.iconSize
            ? { id: s.iconId, contentType: s.iconType, size: s.iconSize, downloadPath: pictureUrl(s.iconId) }
            : null,
        createdAt: s.createdAt,
        memberCount: s._count.members,
      })),
      // How far the person had read each channel while the server kept it
      readMarkers: userData.memberships.flatMap((m) =>
        m.reads.filter((read) => readable.has(read.channelId)).map((read) => ({
          serverId: m.server.id,
          serverName: serverText(m.server),
          channelName: channelText(read.channel),
          lastReadAt: read.lastReadAt,
        }))
      ),
      // What the person chose to hear: per server, and per channel they read (a server's default has no channel name)
      notificationSettings: userData.memberships.flatMap((m) =>
        (m.notifications ?? [])
          .filter((setting) => setting.channelId === null || readable.has(setting.channelId))
          .map((setting) => ({
            serverId: m.server.id,
            serverName: serverText(m.server),
            channelName: setting.channel ? channelText(setting.channel) : null,
            level: setting.level,
          }))
      ),
      // The person's files. The bytes are fetched from downloadPath while signed in; the path asks again who may read them.
      attachments: attachments.map((file) => {
        const other = file.conversation ? (file.conversation.userOneId === user.id ? file.conversation.userTwo : file.conversation.userOne) : null;
        return {
          id: file.id,
          size: file.size,
          uploadedAt: file.createdAt,
          // When the message naming it was stored, or null while it is still waiting to be sent
          sentAt: file.e2eeSentAt,
          serverId: file.channel?.server.id ?? null,
          serverName: file.channel ? serverText(file.channel.server) : null,
          channelName: channelNameIfReadable(file.channelId, file.channel ? channelText(file.channel) : undefined),
          conversationId: file.conversationId ?? null,
          withName: file.conversation ? (other ? toPublicUser(other).name : null) : null,
          downloadPath: attachmentUrl(file.id),
        };
      }),
      moderation: {
        bans: bans.map((ban) => ({
          serverId: ban.server.id,
          serverName: serverText(ban.server),
          role: ban.role,
          reason: ban.reason,
          bannedAt: ban.createdAt,
        })),
        timeouts: timeouts.map((timeout) => ({
          serverId: timeout.server.id,
          serverName: serverText(timeout.server),
          reason: timeout.reason,
          issuedAt: timeout.createdAt,
          until: timeout.until,
        })),
        // An entry the person took part in, as the actor, as the target or both
        actions: moderationActions.map((entry) => ({
          serverId: entry.server.id,
          serverName: serverText(entry.server),
          action: entry.action,
          asActor: entry.actorId === user.id,
          asTarget: entry.targetId === user.id,
          reason: entry.reason,
          durationSeconds: entry.durationSeconds,
          role: entry.role,
          at: entry.createdAt,
        })),
        // Each time whoever runs the site suspended the account or restored it
        account: (userData.suspensionEntries ?? []).map((entry) => ({ action: entry.action, reason: entry.reason, until: entry.until, at: entry.createdAt })),
      },
      // What happened to the account itself, newest first; the same list Settings shows, without its limit
      securityLog: securityLog.map((event) => ({ kind: event.kind, detail: event.detail, at: event.at })),
      devices: devices.map((device) => ({ id: device.id, addedAt: device.createdAt, removedAt: device.revokedAt })),
      passkeys: passkeys.map((key) => ({ name: key.name, addedAt: key.createdAt, lastUsedAt: key.lastUsedAt })),
      pushAddresses: pushSubscriptions.map((push) => ({ address: push.endpoint, language: push.language, addedAt: push.createdAt })),
      invites: invites.map((invite) => ({
        serverId: invite.server.id,
        serverName: serverText(invite.server),
        createdAt: invite.createdAt,
        expiresAt: invite.expiresAt,
        maxUses: invite.maxUses,
        uses: invite.uses,
        revokedAt: invite.revokedAt,
      })),
      // Only while end-to-end encryption is on: the server's index of the ciphertexts, the readable part is exported on the device
      ...(encrypted ? { encryptedConversations: encrypted } : {}),
      blocks: blocksMade.map((block) => ({ name: block.blocked.name, blockedAt: block.createdAt })),
      reports: reportsFiled.map((report) => ({
        kind: report.e2eeMessageId !== null ? "message" : "user",
        reason: report.reason,
        note: report.note,
        serverId: report.server?.id ?? null,
        serverName: report.server ? serverText(report.server) : null,
        reportedAt: report.createdAt,
        handled: report.handledAt !== null,
      })),
    };

    return NextResponse.json(exportData);
  } catch (error) {
    console.error("Export error:", error);
    return NextResponse.json(
      { error: "Failed to export data" },
      { status: 500 }
    );
  }
}
