"use client";

import { useLayoutEffect, useRef, type MouseEvent } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import Avatar from "@/components/Avatar";
import { useDirect } from "@/components/direct/DirectProvider";
import { usePanels } from "@/components/chat/Panels";
import { useServerName, useSealedServerNames } from "@/components/chat/SealedNames";
import { useI18n } from "@/i18n/I18nProvider";
import { requestDrawerOnArrival } from "@/lib/panels";
import { pathTo } from "@/site/routes";

/** One server on the rail, with what is unread in it when the page was made. */
export interface RailServer {
  id: string;
  name: string;
  /** The sealed name (base64url) of a server on end-to-end encryption, whose `name` is empty: the name the device opens, or a placeholder and a lock. */
  nameSealed?: string | null;
  /** The server's icon, or null/absent for the first letter of its name. */
  iconId?: string | null;
  unread: boolean;
  mentions: number;
}

/**
 * The strip of servers on the left of the phone's drawer: the person's messages on top, then a tile per server (the
 * one open is marked with a bar and a rounder shape, the others show a dot when something is unread and the count of
 * mentions), then a way to the list of servers, where one is created or joined. On a wide screen the page's columns
 * do the same work and the rail is not shown.
 *
 * A tap on a server or on the messages opens that page on its drawer, so the channels (or conversations) are what the
 * person sees next; a tap on the one already open stays where it is.
 */
export default function ServerRail({
  servers,
  activeId,
  messagesActive = false,
}: {
  servers: RailServer[];
  /** The server that is open; null on the messages pages. */
  activeId: string | null;
  /** The messages are what is open. */
  messagesActive?: boolean;
}) {
  const { lang, t } = useI18n();
  const { enabled, unreadTotal } = useDirect();
  const unreadMessages = enabled ? unreadTotal : 0;
  const { show } = usePanels();
  const openName = useServerName("", true);
  const nameOf = useSealedServerNames(servers);

  // A plain tap on a tile: another page opens on its drawer; the page that is open just shows its drawer. A tap with a
  // modifier key opens a new tab, which starts on its own.
  const onTap = (event: MouseEvent<HTMLAnchorElement>, open: boolean) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (open) {
      event.preventDefault();
      show("drawer");
    } else requestDrawerOnArrival();
  };

  // A long list scrolls: the server that is open starts in the middle of the rail, not out of sight below it. The rail
  // is set directly: scrollIntoView would also slide the row of panels the rail sits in.
  const railRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const rail = railRef.current;
    const tile = rail?.querySelector<HTMLElement>(".rail-item.is-active");
    if (rail && tile) rail.scrollTop = tile.offsetTop - (rail.clientHeight - tile.offsetHeight) / 2;
  }, [activeId]);

  return (
    <nav ref={railRef} className="server-rail" aria-label={t.header.servers}>
      <Link
        href={pathTo(lang, "messages")}
        prefetch={false}
        className={`rail-tile rail-messages${messagesActive ? " is-active" : ""}`}
        aria-current={messagesActive ? "page" : undefined}
        onClick={(event) => onTap(event, messagesActive)}
        aria-label={unreadMessages > 0 ? t.header.messagesUnread(unreadMessages) : t.header.messages}
        title={t.header.messages}
      >
        <Icon name="message" size={22} />
        {unreadMessages > 0 && (
          <span className="mention-badge rail-badge" aria-hidden="true">
            {unreadMessages > 99 ? "99+" : unreadMessages}
          </span>
        )}
      </Link>

      <hr className="rail-divider" />

      <ul className="rail-list">
        {servers.map((listed) => {
          const active = listed.id === activeId;
          // The name of a server on end-to-end encryption is the one the device opened, here or on another page of this session; the
          // open server's own page has it first. Until then the placeholder and a lock.
          const own = nameOf(listed);
          const shown = listed.nameSealed && active && !openName.locked ? { name: openName.name, locked: false } : own;
          const server = { ...listed, name: shown.name };
          return (
            <li key={server.id} className={`rail-item${active ? " is-active" : ""}${!active && server.unread ? " is-unread" : ""}`}>
              <Link
                href={pathTo(lang, "server", { id: server.id })}
                prefetch={false}
                className="rail-tile rail-server"
                aria-current={active ? "page" : undefined}
                onClick={(event) => onTap(event, active)}
                title={server.name}
              >
                <Avatar className="rail-icon" name={shown.locked ? "" : server.name} locked={shown.locked} pictureId={server.iconId ?? null} />
                <span className="sr-only">
                  {server.name}
                  {!active && server.unread ? `. ${t.unread.server}` : ""}
                  {!active && server.mentions > 0 ? `. ${t.unread.serverMentions(server.mentions)}` : ""}
                </span>
                {!active && server.mentions > 0 && (
                  <span className="mention-badge rail-badge" aria-hidden="true">
                    {server.mentions > 99 ? "99+" : server.mentions}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>

      <Link href={pathTo(lang, "servers")} prefetch={false} className="rail-tile rail-add" aria-label={t.panels.browse} title={t.panels.browse}>
        <Icon name="plus" size={22} />
      </Link>
    </nav>
  );
}
