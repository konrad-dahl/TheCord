"use client";

import { createContext, useContext, type ReactNode } from "react";
import Avatar from "@/components/Avatar";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * The name of a server on end-to-end encryption, as the device opened it. After the switch the database's `name` is the row's own
 * id and the real name is sealed (docs/security/legacy-purge.md, The names), so a page that draws the name never draws the row's
 * value: the server component says that the name is sealed, and the text here is what EncryptedServerWorkspace opened with the
 * name key, or a neutral placeholder while this device holds no key yet.
 */
const Opened = createContext<{ name: string | null } | null>(null);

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

/** The server's icon: the picture when there is one, else the first letter of the opened name (a question mark while there is none). */
export function ServerIcon({ plain, sealed, pictureId, className }: { plain: string; sealed: boolean; pictureId: string | null; className: string }) {
  const { name, locked } = useServerName(plain, sealed);
  return <Avatar className={className} name={locked ? "" : name} pictureId={pictureId} />;
}
