"use client";

import { useLayoutEffect, useRef } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import { useDirect } from "@/components/direct/DirectProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/** One server on the rail, with what is unread in it when the page was made. */
export interface RailServer {
  id: string;
  name: string;
  unread: boolean;
  mentions: number;
}

/**
 * The strip of servers on the left of the phone's drawer: the person's messages on top, then a tile per server (the
 * one open is marked with a bar and a rounder shape, the others show a dot when something is unread and the count of
 * mentions), then a way to the list of servers, where one is created or joined. On a wide screen the page's columns
 * do the same work and the rail is not shown.
 */
export default function ServerRail({ servers, activeId }: { servers: RailServer[]; activeId: string }) {
  const { lang, t } = useI18n();
  const { enabled, unreadTotal } = useDirect();
  const unreadMessages = enabled ? unreadTotal : 0;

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
        className="rail-tile rail-messages"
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
        {servers.map((server) => {
          const active = server.id === activeId;
          return (
            <li key={server.id} className={`rail-item${active ? " is-active" : ""}${!active && server.unread ? " is-unread" : ""}`}>
              <Link
                href={pathTo(lang, "server", { id: server.id })}
                prefetch={false}
                className="rail-tile rail-server"
                aria-current={active ? "page" : undefined}
                title={server.name}
              >
                <span aria-hidden="true">{[...server.name][0]?.toUpperCase()}</span>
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
