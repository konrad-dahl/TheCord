// What the three chat screens and the frame are made of, as plain JSON. The old Next pages draw from these objects and
// /api/chat/* sends them to the chat client unchanged, so a screen's data is computed in one place whoever asks.
import type { MemberRole } from "@prisma/client";
import type { PublicUser } from "@/lib/public-user";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import type { ServerSettings } from "@/lib/notification-levels";
import type { ConversationSummary } from "@/lib/direct";
import type { FactorStatus } from "@/lib/second-factor/store";
import type { AuditPage } from "@/lib/audit";
import type { CutoverStatus, NO_HISTORY } from "@/lib/legacy-cutover";
import type { ReportRow } from "@/lib/reports";

/** The second-factor step of a session that has not shown it (the step "ok" is the absence of this outcome). */
export interface FactorNeeded {
  kind: "factorNeeded";
  step: "enrol" | "verify";
  /** The session is an impersonated one: it can never hold a proof, and the check is not offered. */
  impersonated: boolean;
  /** The chat origin's way in finished less than a minute ago: the person is not sent round it again (a loop), the check is drawn. */
  wayInJustRan: boolean;
  totp: boolean;
  passkeys: number;
}

/** The person has not accepted the terms in force. */
export interface TermsNeeded {
  kind: "termsNeeded";
  acceptedVersion: string | null;
  currentVersion: string;
}

/** A screen that is not the page itself: the person is sent on, the address names nothing, or they are not let in. */
export type PageRedirect = { kind: "redirect"; target: string };
export type PageNotFound = { kind: "notFound"; what: "server" | "channel" | "conversation" };

/** A member as the server's page lists them: the public shape, the date as an ISO string. */
export interface WireMember {
  id: string;
  role: MemberRole;
  userId: string;
  serverId: string;
  createdAt: string;
  user: PublicUser;
}

/** What each server on the rail shows. A sealed name is sent as an empty `name` with `nameSealed` set, as the page always did. */
export interface RailEntry {
  id: string;
  name: string;
  /** The sealed name (base64url) a device that holds the key opens; `name` is empty then. */
  nameSealed?: string;
  iconId: string | null;
  /** How many people wait to be let in; only for a server where the person may let them in. */
  waiting?: number;
}

export interface ServerPageOk {
  kind: "ok";
  /**
   * The end-to-end encryption switch is on. The chat client does not choose by it: where it is not true it stops the composer and says
   * so. It has to stay in the answer, because a browser can still hold an older build that draws the plaintext workspace without it.
   */
  encrypted: boolean;
  serverId: string;
  /** The channel the address names (null on the server's own address, which has no channel to show). */
  channelId: string | null;
  server: {
    id: string;
    /** The row's `name`; on a sealed server with the switch on this is the row's own id, so it is never sent: see `nameSealed`. */
    name: string;
    /** The sealed name (base64url) when the switch is on and the server's name is sealed; null otherwise. */
    nameSealed: string | null;
    description: string | null;
    iconId: string | null;
    isRestricted: boolean;
  };
  viewer: PublicUser;
  member: { id: string; role: MemberRole };
  channels: RealtimeChannel[];
  members: WireMember[];
  /** Every channel with nothing unread, which the device replaces with its own count. */
  unread: Record<string, { unread: boolean; mentions: number }>;
  notifications: ServerSettings;
  /** Always 0, and read by nothing here: a browser with an older build adds it to the mentions its device has counted. */
  otherMentions: 0;
  rail: RailEntry[];
  /** Present for an owner or a moderator: the live link, or all null when none admits anyone now. */
  invite: { code: string | null; expiresAt: string | null; maxUses: number | null; uses: number; preview?: string } | null;
  moderates: boolean;
  openReports: number;
  /** How many people wait to be let in, for an owner or a moderator; null for anyone else. */
  waiting: number | null;
  /** Who is timed out and until when, for an owner or a moderator. */
  timeouts: Record<string, string>;
  /** The time-out the person is under, or null. */
  ownTimeout: { until: string; reason: string } | null;
  blockedIds: string[];
  /** The message `?m=` names, when the address is a channel's. */
  linkedMessageId: string | null;
  voiceAvailable: boolean;
}

export type ServerPage =
  | ServerPageOk
  | PageRedirect
  | PageNotFound
  | { kind: "noAccess" }
  /** A person who is out because of a ban reads why. A sealed server's name is not sent (`serverName` is empty and `nameSealed` set). */
  | { kind: "banned"; serverName: string; nameSealed: boolean; reason: string };

export interface ServerSummary {
  id: string;
  /** Empty for a server on end-to-end encryption: its row holds its own id as a name, which is never sent. `nameSealed` is the sealed name. */
  name: string;
  nameSealed?: string;
  inviteCode?: string | null;
  inviteExpiresAt?: string | null;
  inviteMaxUses?: number | null;
  inviteUses?: number;
  /** The sealed card of the link, when it has one. */
  invitePreview?: string;
  isRestricted: boolean;
  description?: string | null;
  iconId?: string | null;
  memberCount: number;
  /** How many people wait to be let in; only for a server where the person may let them in. */
  waiting?: number;
  role: string;
  /** The encryption is on, so there may be messages: the server cannot see them. */
  encrypted: boolean;
}

export interface ServersPage {
  kind: "ok";
  /** The signed-in person's id: names their device in the browser, which opens the sealed names on the chat origin. */
  viewerId: string;
  firstName: string;
  servers: ServerSummary[];
}

export interface MessagesPageOk {
  kind: "ok";
  /** As on a server's page (ServerPageOk): it chooses nothing in the chat client, and has to stay. */
  encrypted: boolean;
  viewer: PublicUser;
  conversations: ConversationSummary[];
  /** How many servers this person has asked to join and is not in yet. A refused request counts, as it reads as waiting everywhere. */
  waitingToJoin: number;
  /** The conversation the address names, or null on the list's own address. */
  active: { id: string; other: PublicUser | null; canSend: boolean } | null;
  blockedIds: string[];
  rail: RailEntry[];
  /** The time the page was made, for the relative times in the list. */
  now: string;
}

export type MessagesPage = MessagesPageOk | PageNotFound;

/** What the frame needs of the signed-in person (GET /api/chat/me). */
export interface ChatMe {
  user: PublicUser & { email: string };
  secondFactor: { step: "ok" | "enrol" | "verify"; impersonated: boolean; wayInJustRan: boolean };
  /** The main origin (scheme and host): where the account page and the sign-out are, which the chat origin links to. */
  mainOrigin: string;
  terms: { accepted: boolean; acceptedVersion: string | null; currentVersion: string };
  /** Null while the session has no proof or the terms are not accepted: no live connection is opened then. Otherwise 0, since what is unread is the device's to count. */
  unreadTotal: 0 | null;
  /** Which factors the person has; null when the second factor is switched off for this process. */
  factors: FactorStatus | null;
}

/** One person on the server's ban list, with whether the viewer outranks the role the person had (only then is the lift offered). */
export interface SettingsBan {
  id: string;
  userId: string;
  user: PublicUser;
  reason: string;
  createdAt: string;
  canUnban: boolean;
}

export interface ServerSettingsOk {
  kind: "ok";
  serverId: string;
  /** The signed-in person's id: names their device record in the browser, which the encryption panel opens on the chat origin. */
  viewerId: string;
  /** `name` is empty and `nameSealed` set (base64url) for a server on end-to-end encryption: its row holds the row's id as a name, which no page draws. */
  server: { name: string; nameSealed: string | null; iconId: string | null; description: string | null; requireApproval: boolean };
  /** The viewer's role: an owner or a moderator, nobody else gets this answer. */
  role: MemberRole;
  /** The members the owner may hand the server to; empty for a moderator, who is not offered the form. */
  transferCandidates: PublicUser[];
  /** The people waiting to be let in, oldest first. */
  pending: { userId: string; name: string; avatarId: string | null; requestedAt: string }[];
  /** The page of the moderation log `before` asks for (the newest one without it). */
  audit: AuditPage;
  /** The `before` the page was read with, as the address carried it: the paging shows the way back to the newest when it is set. */
  before: string | null;
  bans: SettingsBan[];
  /**
   * Where the server stands in its switch to end-to-end encryption, only for an owner and only while the encryption is on. `legacy` and
   * `backupWindowDays` are read by nothing here: an older build's page needs them (NO_HISTORY in lib/legacy-cutover.ts).
   */
  cutover: { status: CutoverStatus; legacy: typeof NO_HISTORY; backupWindowDays: number } | null;
  /**
   * The open encrypted groups the owner may restart: the server's own (`channel: null`) and private channels'. Null for anyone
   * but the owner, and while the encryption is off. A sealed channel's `name` is empty, as the server's is.
   */
  restartable: { groupId: string; channel: { id: string; name: string; nameSealed: string | null } | null }[] | null;
}

/** A server's settings: the page, or why there is none. The person who is out because of a ban reads why, as on the server's own page. */
export type ServerSettingsPage =
  | ServerSettingsOk
  | PageNotFound
  | { kind: "noAccess" }
  | { kind: "banned"; serverName: string; nameSealed: boolean; reason: string };

export interface ReportsOk {
  kind: "ok";
  /** The server whose queue it is; null for the site's own queue (the main origin's page, not a chat address). */
  serverId: string | null;
  /** The signed-in person's id (the device's profile on the chat origin). */
  viewerId: string;
  /** Empty for a server on end-to-end encryption (see `nameSealed`). */
  serverName: string;
  nameSealed: string | null;
  showHandled: boolean;
  reports: ReportRow[];
}

/** A queue of reports: the page, or why there is none (for a person who may not read it, "noAccess" and nothing of the queue). */
export type ReportsPage =
  | ReportsOk
  | PageNotFound
  | { kind: "noAccess" }
  | { kind: "banned"; serverName: string; nameSealed: boolean; reason: string };
