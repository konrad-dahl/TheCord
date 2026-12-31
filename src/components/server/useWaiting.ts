"use client";

import { useEffect, useState } from "react";
import { useDirect } from "@/components/direct/DirectProvider";

/**
 * How many people wait to be let into each server, by the server's id: what the page was made with, and then what the person's own stream says
 * (`join.waiting`, when somebody asks or is answered, and each time the stream opens). It holds only the servers in `initial`, which are the
 * ones where this person may let people in.
 */
export function useWaiting(initial: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  const { subscribe } = useDirect();
  const [told, setTold] = useState<Record<string, number>>({});
  // A page that is made again brings numbers of its own, which are newer than what was told before
  const sent = JSON.stringify(initial);
  const [seen, setSeen] = useState(sent);
  if (seen !== sent) {
    setSeen(sent);
    setTold({});
  }
  useEffect(() => subscribe((signal) => {
    if (signal.type === "join.waiting") setTold((was) => (was[signal.serverId] === signal.waiting ? was : { ...was, [signal.serverId]: signal.waiting }));
  }), [subscribe]);
  return Object.fromEntries(Object.entries(initial).map(([id, count]) => [id, told[id] ?? count]));
}
