"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { applyPresence, type PresenceMap, type PresenceState } from "@/lib/realtime/presence-state";

/**
 * Who is online, idle or offline in the server on show. The workspace feeds it from the stream's presence.changed
 * events and the member list reads it: they are siblings on the page, so the picture sits above both. Without a
 * provider everyone reads as offline and an event goes nowhere.
 */
const StatesContext = createContext<PresenceMap>({});
const ApplyContext = createContext<(userId: string, state: PresenceState) => void>(() => {});

export function PresenceProvider({ children }: { children: ReactNode }) {
  const [states, setStates] = useState<PresenceMap>({});
  const apply = useCallback(
    (userId: string, state: PresenceState) => setStates((previous) => applyPresence(previous, userId, state)),
    [],
  );
  return (
    <ApplyContext.Provider value={apply}>
      <StatesContext.Provider value={useMemo(() => states, [states])}>{children}</StatesContext.Provider>
    </ApplyContext.Provider>
  );
}

/** The state of every member the stream has told about. */
export function usePresence(): PresenceMap {
  return useContext(StatesContext);
}

/** Take one presence.changed into the picture. */
export function useApplyPresence(): (userId: string, state: PresenceState) => void {
  return useContext(ApplyContext);
}
