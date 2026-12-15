"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useI18n } from "@/i18n/I18nProvider";

interface Blocks {
  /** The ids of the people the viewer has blocked: their messages are hidden behind a notice. */
  blocked: ReadonlySet<string>;
  /** Block a person. Resolves to null when it worked, and to the sentence to show when it did not. */
  block: (userId: string) => Promise<string | null>;
  /** Take a block back, with the same answer. */
  unblock: (userId: string) => Promise<string | null>;
}

const NO_ONE: ReadonlySet<string> = new Set();

// Without a provider nobody is blocked and nothing can be: a list shown outside a page that knows the blocks stays as it was
const BlocksContext = createContext<Blocks>({ blocked: NO_ONE, block: async () => null, unblock: async () => null });

/**
 * What the page that holds a message list knows about the viewer's blocks (the ids come from the server with the page), and
 * the two calls that change them. The set follows a press at once, so the messages of a person just blocked are hidden
 * without a reload.
 */
export function BlocksProvider({ initial, children }: { initial: readonly string[]; children: ReactNode }) {
  const { t, err } = useI18n();
  const [blocked, setBlocked] = useState<ReadonlySet<string>>(() => new Set(initial));

  const change = useCallback(
    async (userId: string, on: boolean): Promise<string | null> => {
      const fallback = on ? t.safety.blockFailed : t.safety.unblockFailed;
      try {
        const res = await fetch(on ? "/api/blocks" : `/api/blocks/${encodeURIComponent(userId)}`, {
          method: on ? "POST" : "DELETE",
          credentials: "include",
          ...(on && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          return typeof data.error === "string" ? err(data.error) : fallback;
        }
        setBlocked((prev) => {
          const next = new Set(prev);
          if (on) next.add(userId);
          else next.delete(userId);
          return next;
        });
        return null;
      } catch {
        return fallback;
      }
    },
    [err, t],
  );

  const value = useMemo<Blocks>(
    () => ({ blocked, block: (userId) => change(userId, true), unblock: (userId) => change(userId, false) }),
    [blocked, change],
  );
  return <BlocksContext.Provider value={value}>{children}</BlocksContext.Provider>;
}

export function useBlocks(): Blocks {
  return useContext(BlocksContext);
}
