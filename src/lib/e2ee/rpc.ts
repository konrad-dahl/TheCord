/** The messages between the page and its worker. */
export const METHODS = [
  "open",
  "joinWelcomesNow",
  "createGroup",
  "groups",
  "requestJoin",
  "requestJoinServer",
  "addDevices",
  "removeDevices",
  "commit",
  "admitPending",
  "applyRemovals",
  "syncChannel",
  "applicant",
  "approvePerson",
  "voiceKey",
  "send",
  "receive",
  "deliver",
  "forgetKeys",
  "ack",
  "beginSetup",
  "completeSetup",
  "recoveryStatus",
  "restoreWithRecoveryKey",
  "restoreWithPasskey",
  "requestEnrolment",
  "completeEnrolment",
  "cancelEnrolment",
  "waitingEnrolments",
  "approveEnrolment",
  "devices",
  "revokeDevice",
  "rotateRecoveryKey",
  "addPasskeyUnlock",
  "contact",
  "markVerified",
  "deferVerification",
  "acceptKeyChange",
  "scanMatches",
] as const;
export type Method = (typeof METHODS)[number];

/** The direct-message methods the page may call (`dm.<name>`, answered by `engine.dm`). */
export const DM_METHODS = [
  "open",
  "syncDevices",
  "conversations",
  "receive",
  "receiveMarkers",
  "deliverMarkers",
  "send",
  "edit",
  "remove",
  "react",
  "attach",
  "download",
  "messages",
  "markRead",
  "markers",
  "search",
  "exportAll",
  "reportEvidence",
  "requestHistory",
  "historyRequests",
  "approveHistory",
  "receiveHistory",
] as const;
export type DmMethod = (typeof DM_METHODS)[number];

/** The channel-message methods the page may call (`channels.<name>`, answered by `engine.channels`). */
export const CHANNEL_METHODS = [
  "open",
  "replaced",
  "admit",
  "syncDevices",
  "receive",
  "send",
  "edit",
  "remove",
  "react",
  "attach",
  "download",
  "messages",
  "unread",
  "markRead",
  "search",
  "mentions",
] as const;
export type ChannelMethod = (typeof CHANNEL_METHODS)[number];

/** The sealed-name methods the page may call (`names.<name>`, answered by `engine.names`). */
export const NAMES_METHODS = ["hasKey", "keyUnsent", "wasSealed", "createKey", "replaceLostKey", "rotateKey", "rotateIfDue", "resealDue", "reseal", "markResealed", "seal", "switchNames", "serverName", "channelNames", "searchChannels", "inviteCard", "inviteKey", "publishKey", "receiveKeys"] as const;
export type NamesMethod = (typeof NAMES_METHODS)[number];

/** The build-comparison methods the page may call (`builds.<name>`, answered by `engine.builds`). */
export const BUILDS_METHODS = ["publish", "warnings"] as const;
export type BuildsMethod = (typeof BUILDS_METHODS)[number];

/** The methods about the people of a server's group the page may call (`people.<name>`, answered by `engine.people`). */
export const PEOPLE_METHODS = ["mine", "inside", "waiting", "approve", "withdraw", "refuse", "refused", "recognise", "carryOut", "putOut"] as const;
export type PeopleMethod = (typeof PEOPLE_METHODS)[number];

export interface StartOptions {
  enabled: boolean;
  profile: string;
  apiBase?: string;
}

export type Request = { id: number; method: "start"; args: [StartOptions] } | { id: number; method: Method | `dm.${DmMethod}` | `channels.${ChannelMethod}` | `names.${NamesMethod}` | `builds.${BuildsMethod}` | `people.${PeopleMethod}`; args: unknown[] };

export interface Reply {
  id: number;
  ok: boolean;
  value?: unknown;
  error?: { name: string; message: string; status?: number };
}
