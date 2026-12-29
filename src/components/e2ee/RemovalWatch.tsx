"use client";

import { useEffect, useRef } from "react";
import { useDirect } from "@/components/direct/DirectProvider";
import type { E2eeClient } from "@/lib/e2ee/client";

/**
 * Makes the commit a departure left owed (`e2ee.removal`, told to the owners and moderators) on whatever page of the app they
 * are on, and not only on that server's own. It draws nothing. The person's device is opened when the event arrives and closed
 * again, so no page starts a worker for this until there is something to do. A page that holds its own device for the server
 * answers the same event: the engine works under one lock per profile, and the second to get there finds nothing owed.
 */
export default function RemovalWatch({ profile, open }: { profile: string; open?: (profile: string) => Promise<E2eeClient> }) {
  const { subscribe } = useDirect();
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });

  useEffect(() => {
    // One at a time: several groups of one server owe a removal together
    let queue: Promise<void> = Promise.resolve();
    const commit = async (groupId: string) => {
      const client = await (openRef.current ? openRef.current(profile) : import("@/lib/e2ee/client").then(({ E2eeClient }) => E2eeClient.open({ enabled: true, profile })));
      try {
        if (client.state === "ready") await client.applyRemovals(groupId);
      } finally {
        client.close();
      }
    };
    return subscribe((signal) => {
      if (signal.type !== "e2ee.removal") return;
      // A browser that is not in the group leaves it to the others: another admin's, or, for what the server lists, any member's
      // device before it next sends
      queue = queue.then(() => commit(signal.groupId)).catch(() => undefined);
    });
  }, [subscribe, profile]);

  return null;
}
