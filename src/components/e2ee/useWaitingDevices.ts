"use client";

import { useEffect, useState } from "react";
import type { IdentityClient, Subscribe } from "./types";

/**
 * How many devices of the person's own ask to be added. It is read when the page opens and again when the stream says that a request
 * arrived or was answered: nothing here asks on a timer. Without a client (a device that is not ready) it is 0 and asks nothing.
 */
export function useWaitingDevices(client: Pick<IdentityClient, "waitingEnrolments"> | null, subscribe?: Subscribe): number {
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    if (!client) return;
    let live = true;
    const count = () =>
      client.waitingEnrolments().then(
        (list) => live && setWaiting(list.length),
        () => live && setWaiting(0),
      );
    void count();
    const stop = subscribe?.((event) => {
      if (event.type === "e2ee.enrolment.requested" || event.type === "e2ee.enrolment.approved") void count();
    });
    return () => {
      live = false;
      stop?.();
    };
  }, [client, subscribe]);
  return client ? waiting : 0;
}
