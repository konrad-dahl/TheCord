"use client";

import { Children, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Icon from "@/components/Icon";
import { usePanels } from "@/components/chat/Panels";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * The top of the channel column: the server's icon and name on one line (the first child), and behind them, in a panel that hangs
 * from the line (the other children), everything the server offers its member (its description, the notification choice, the invite link, leaving, the reports and the
 * settings). The panel is closed until it is asked for, so the channels start at the top of the column; it closes with Escape, on a
 * tap outside it and when a link inside it is followed. What is in it stays mounted while it is closed, so a half-made choice keeps
 * its state.
 */
export default function ServerMenu({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  // The first child is the line that stays (the icon and the name), the rest is what the menu holds
  const [head, ...menu] = Children.toArray(children);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  // A button elsewhere on the page asks for the menu (the empty chat of an owner who is alone, for the invite link)
  const { menuAsked } = usePanels();
  const [answered, setAnswered] = useState(menuAsked);
  if (answered !== menuAsked) {
    setAnswered(menuAsked);
    setOpen(true);
  }
  // The keyboard goes on from the top of the menu that opened. On a phone the drawer takes the focus as it slides in.
  useEffect(() => {
    if (menuAsked > 0) toggleRef.current?.focus({ preventScroll: true });
  }, [menuAsked]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setOpen(false);
      toggleRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`server-menu${open ? " is-open" : ""}`}>
      <div className="server-menu-head">
        {head}
        <button
          ref={toggleRef}
          type="button"
          className="server-menu-toggle"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={t.server.menu}
          onClick={() => setOpen((was) => !was)}
        >
          <Icon name="chevron-down" size={16} />
        </button>
      </div>
      {/* A link inside the panel closes it; the page it leads to takes over */}
      <div
        id={panelId}
        className="server-menu-panel"
        hidden={!open}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a[href]")) setOpen(false);
        }}
      >
        {menu}
      </div>
    </div>
  );
}
