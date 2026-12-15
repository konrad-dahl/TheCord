/** The messages between the page and its worker. */
export const METHODS = [
  "open",
  "joinWelcomesNow",
  "createGroup",
  "groups",
  "requestJoin",
  "addDevices",
  "removeDevices",
  "commit",
  "admitPending",
  "send",
  "receive",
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
  "revokeDevice",
  "rotateRecoveryKey",
  "addPasskeyUnlock",
  "contact",
  "markVerified",
  "acceptKeyChange",
  "scanMatches",
] as const;
export type Method = (typeof METHODS)[number];

export interface StartOptions {
  enabled: boolean;
  profile: string;
  apiBase?: string;
}

export type Request = { id: number; method: "start"; args: [StartOptions] } | { id: number; method: Method; args: unknown[] };

export interface Reply {
  id: number;
  ok: boolean;
  value?: unknown;
  error?: { name: string; message: string; status?: number };
}
