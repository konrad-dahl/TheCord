import type { E2eeClient } from "@/lib/e2ee/client";

/** What the screens of the identity use of the page's handle on the worker: a test gives them a stand-in with the same methods. */
export type IdentityClient = Pick<
  E2eeClient,
  | "state"
  | "refresh"
  | "beginSetup"
  | "completeSetup"
  | "restoreWithRecoveryKey"
  | "restoreWithPasskey"
  | "requestEnrolment"
  | "completeEnrolment"
  | "cancelEnrolment"
  | "waitingEnrolments"
  | "approveEnrolment"
  | "recoveryStatus"
  | "contact"
  | "markVerified"
  | "deferVerification"
  | "acceptKeyChange"
>;

/** The events of the person's own stream that these screens react to (`e2ee.enrolment.requested`, `e2ee.enrolment.approved`), and `connected` each time the stream opens. */
export type IdentityEvent = { type: string; id?: string };
export type Subscribe = (handler: (event: IdentityEvent) => void) => () => void;

/** What the list of the person's devices uses. */
export type DevicesClient = Pick<E2eeClient, "devices" | "revokeDevice"> & { people: Pick<E2eeClient["people"], "mine"> };

/** What the history block uses of the device: the transfer of history between the person's own devices (`dm.requestHistory` and the rest). */
export type HistoryClient = { dm: Pick<E2eeClient["dm"], "requestHistory" | "historyRequests" | "approveHistory" | "receiveHistory"> };
