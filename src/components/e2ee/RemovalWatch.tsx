"use client";

import { useEffect, useRef } from "react";
import { useDirect } from "@/components/direct/DirectProvider";
import type { E2eeClient } from "@/lib/e2ee/client";

/**
 * Does what a server's group waits for (told to the owners and moderators) on whatever page of the app they are on, and not only on
 * that server's own: the commit a departure left owed (`e2ee.removal`), and the admission of a device that asks in
 * (`e2ee.join.requested`): one of the person's own, whose code they have just typed on the messages page, or one of somebody who was let
 * in. The stream says it again as it opens, for a request nobody was there to hear (lib/e2ee-server/missed-joins.ts). Who may come
 * in is decided by the engine (`admitPending`), as on the server's page. It draws nothing. The person's device is opened when the event
 * arrives and closed again, so no page starts a worker for this until there is something to do. A page that holds its own device for the
 * server answers the same event: the engine works under one lock per profile, and the second to get there finds nothing to do.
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
    const withDevice = async (work: (client: E2eeClient) => Promise<unknown>) => {
      const client = await (openRef.current ? openRef.current(profile) : import("@/lib/e2ee/client").then(({ E2eeClient }) => E2eeClient.open({ enabled: true, profile })));
      try {
        if (client.state === "ready") await work(client);
      } finally {
        client.close();
      }
    };
    const admit = async (client: E2eeClient, groupId: string) => {
      const serverId = (await client.groups()).find((g) => g.groupId === groupId && !g.removed)?.serverId;
      if (!serverId) return;
      const { added } = await client.channels.admit(serverId);
      if (added.length === 0) return;
      // A device reads from its join on: the key to the server's names is sent again for it. This device may have missed a newer one
      await client.names.receiveKeys(groupId, serverId);
      if (await client.names.hasKey(serverId)) await client.names.publishKey(groupId, serverId);
    };
    return subscribe((signal) => {
      // A browser that is not in the group leaves it to the others: another admin's, or, for a removal the server lists, any member's
      // device before it next sends
      if (signal.type === "e2ee.removal") queue = queue.then(() => withDevice((client) => client.applyRemovals(signal.groupId))).catch(() => undefined);
      else if (signal.type === "e2ee.join.requested") queue = queue.then(() => withDevice((client) => admit(client, signal.groupId))).catch(() => undefined);
    });
  }, [subscribe, profile]);

  return null;
}
