"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import Avatar from "@/components/Avatar";
import { useE2ee } from "@/components/e2ee/E2eeProvider";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * The name of a server on end-to-end encryption, as the device opened it. After the switch the database's `name` is the row's own
 * id and the real name is sealed (docs/security/legacy-purge.md, The names), so a page that draws the name never draws the row's
 * value: the server component says that the name is sealed, and the text here is what EncryptedServerWorkspace opened with the
 * name key, or a neutral placeholder while this device holds no key yet.
 */
const Opened = createContext<{ name: string | null } | null>(null);

/**
 * The names this page session has opened, by server and sealed bytes: a list, the rail and a server's own page draw a name at once when
 * any of them opened it before. It lives in the page's memory only (a reload opens the names again on the device) and is keyed by the
 * sealed bytes, so a renamed server is opened afresh.
 */
const openedNames = new Map<string, string>();
const keyOf = (id: string, sealed: string) => `${id}\u0000${sealed}`;
/** A name this device opened, kept for the other places that draw it. */
export function rememberServerName(id: string, sealed: string, name: string): void {
  openedNames.set(keyOf(id, sealed), name);
}

/**
 * The names of a list of servers (the server list, the rail), each as an object: the name, or the placeholder while it is `locked`.
 * The names of servers on end-to-end encryption are opened on the person's device, one device for the page (the provider above this
 * component opens it, and only where a server of the list is sealed); where there is no device (the main origin) they stay locked.
 * A plain name is returned as it is.
 */
export function useSealedServerNames(servers: { id: string; name: string; nameSealed?: string | null }[]): (server: { id: string; name: string; nameSealed?: string | null }) => { name: string; locked: boolean } {
  const { t } = useI18n();
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  const [, opened] = useState(0);

  useEffect(() => {
    if (!client) return;
    const todo = servers.filter((s) => s.nameSealed && !openedNames.has(keyOf(s.id, s.nameSealed)));
    if (todo.length === 0) return;
    let live = true;
    void (async () => {
      let found = false;
      for (const s of todo) {
        try {
          const name = await client.names.serverName(s.id, s.nameSealed);
          if (name) {
            openedNames.set(keyOf(s.id, s.nameSealed!), name);
            found = true;
          }
        } catch {
          // A closed device or a name that does not open stays locked
        }
      }
      if (live && found) opened((n) => n + 1);
    })();
    return () => {
      live = false;
    };
  }, [client, servers]);

  return (s) => {
    if (!s.nameSealed) return { name: s.name, locked: false };
    const name = openedNames.get(keyOf(s.id, s.nameSealed));
    return name ? { name, locked: false } : { name: t.sealedChannels.serverNameLocked, locked: true };
  };
}

/**
 * The names of a server's channels where they stand outside the chat (the settings), opened on the person's device when the page
 * has one (the provider above, on the chat client of a switched server). Null for a sealed name that cannot be opened here.
 */
export function useSealedChannelNames(serverId: string, channels: { id: string; name: string; nameSealed?: string | null }[]): (channel: { id: string; name: string; nameSealed?: string | null }) => string | null {
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  const [names, setNames] = useState<Record<string, string>>({});
  // The list is made anew at every draw: what it asks for is what changes
  const wanted = JSON.stringify(channels.filter((c) => c.nameSealed));

  useEffect(() => {
    const sealed = JSON.parse(wanted) as { id: string; name: string; nameSealed: string }[];
    if (!client || sealed.length === 0) return;
    let live = true;
    client.names.channelNames(serverId, sealed).then(
      (opened) => {
        if (live) setNames(Object.fromEntries(opened.flatMap(({ channel, name }) => (name ? [[channel.id, name]] : []))));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, serverId, wanted]);

  return (channel) => (channel.nameSealed ? (names[channel.id] ?? null) : channel.name);
}

/** Held by EncryptedServerWorkspace: `name` is the opened name, or null while the device cannot open it. */
export function SealedServerName({ name, children }: { name: string | null; children: ReactNode }) {
  return <Opened.Provider value={{ name }}>{children}</Opened.Provider>;
}

/**
 * The name to show for a server. A name that is not sealed is shown as it is. A sealed one is the opened name, or the placeholder;
 * the `plain` text of a sealed server is never read (the page leaves it empty).
 */
export function useServerName(plain: string, sealed: boolean): { name: string; locked: boolean } {
  const { t } = useI18n();
  const opened = useContext(Opened);
  if (!sealed) return { name: plain, locked: false };
  if (opened?.name) return { name: opened.name, locked: false };
  return { name: t.sealedChannels.serverNameLocked, locked: true };
}

/** The server's name in its header and wherever else a title is drawn. */
export function ServerNameText({ plain, sealed }: { plain: string; sealed: boolean }) {
  const { t } = useI18n();
  const { name, locked } = useServerName(plain, sealed);
  return (
    <span title={locked ? t.sealedChannels.nameLockedHint : undefined} data-name-locked={locked ? "" : undefined}>
      {name}
    </span>
  );
}

/** The server's icon: the picture when there is one, else the first letter of the opened name on the server's own colour (a lock while the name is not open). */
export function ServerIcon({ serverId, plain, sealed, pictureId, className }: { serverId: string; plain: string; sealed: boolean; pictureId: string | null; className: string }) {
  const { name, locked } = useServerName(plain, sealed);
  return <Avatar className={className} name={locked ? "" : name} locked={locked} tintId={serverId} pictureId={pictureId} />;
}
