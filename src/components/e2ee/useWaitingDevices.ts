"use client";

import { useEffect, useState } from "react";
import type { IdentityClient, Subscribe } from "./types";

/**
 * How many devices of the person's own ask to be added. It is read when the page opens and again when the stream says that a request
 * arrived or was answered or has come back after a break, and once more when the first of them runs out, which no event tells. Without a client (a device that is not ready) it is 0 and asks nothing.
 */
export function useWaitingDevices(client: Pick<IdentityClient, "waitingEnrolments"> | null, subscribe?: Subscribe): number {
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    if (!client) return;
    let live = true;
    let ends: ReturnType<typeof setTimeout> | undefined;
    const count = async () => {
      const list = await client.waitingEnrolments().catch(() => []);
      if (!live) return;
      setWaiting(list.length);
      clearTimeout(ends);
      const next = Math.min(...list.map((e) => Date.parse(e.expiresAt)).filter(Number.isFinite)) - Date.now();
      // The server says what has run out. Half a minute at least, for a clock here that runs ahead of its own
      if (Number.isFinite(next)) ends = setTimeout(() => void count(), Math.max(next, 30_000) + 1000);
    };
    void count();
    const stop = subscribe?.((event) => {
      if (event.type === "e2ee.enrolment.requested" || event.type === "e2ee.enrolment.approved" || event.type === "connected") void count();
    });
    return () => {
      live = false;
      clearTimeout(ends);
      stop?.();
    };
  }, [client, subscribe]);
  return client ? waiting : 0;
}
