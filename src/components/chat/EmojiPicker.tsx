"use client";

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { COMMON_EMOJI, EMOJI_ENTRIES, EMOJI_GROUPS, searchEmoji } from "@/lib/emoji-data";
import { useI18n } from "@/i18n/I18nProvider";

interface EmojiPickerProps {
  /** The button that opened the picker: the picker sits next to it and leaves when anything outside is pressed. */
  anchor: HTMLElement;
  onPick: (emoji: string) => void;
  /** Closes the picker. `restoreFocus` is true when the keyboard closed it, so the focus goes back to the button. */
  onClose: (restoreFocus: boolean) => void;
}

const COLUMNS = 8;
const WIDTH = 328;
const HEIGHT = 348;
const MARGIN = 8;

/**
 * The reaction picker: a search box, the common emoji and the rest by group. It runs offline from the list in
 * `lib/emoji-data.ts` and makes no network call. It opens next to the button that opened it and grows from that
 * corner (a short ease-out; the reduced-motion rule in the styles removes it). The search box has the focus first;
 * the arrow keys move over the emoji (Down from the box enters the grid, Up from the top row returns), Enter or Space
 * pick, Escape closes and puts the focus back on the button.
 */
export default function EmojiPicker({ anchor, onPick, onClose }: EmojiPickerProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const sections = useMemo(() => {
    if (query.trim() !== "") return [{ key: "found", title: "", emoji: searchEmoji(query).map((e) => e.emoji) }];
    return [
      { key: "common", title: t.chat.pickerCommon, emoji: [...COMMON_EMOJI] as string[] },
      ...EMOJI_GROUPS.map((group) => ({
        key: group,
        title: t.chat.pickerGroups[group],
        emoji: EMOJI_ENTRIES.filter((e) => e.group === group).map((e) => e.emoji),
      })),
    ];
  }, [query, t]);
  const flat = useMemo(() => sections.flatMap((section) => section.emoji), [sections]);
  const lastIndex = flat.length - 1;
  const current = Math.min(active, Math.max(lastIndex, 0));

  // Beside the button: below it when there is room, above it otherwise, and never outside the window
  const place = useMemo(() => {
    const rect = anchor.getBoundingClientRect();
    const left = Math.min(Math.max(rect.right - WIDTH, MARGIN), Math.max(window.innerWidth - WIDTH - MARGIN, MARGIN));
    const below = window.innerHeight - rect.bottom >= HEIGHT + MARGIN || rect.top < HEIGHT + MARGIN;
    return below
      ? { top: Math.min(rect.bottom + 4, Math.max(window.innerHeight - HEIGHT - MARGIN, MARGIN)), left, origin: "top right" }
      : { top: rect.top - HEIGHT - 4, left, origin: "bottom right" };
  }, [anchor]);

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  // A press outside closes it; the button that opened it handles its own press
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || anchor.contains(target)) return;
      onClose(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [anchor, onClose]);

  const focusEmoji = (index: number) => {
    setActive(index);
    gridRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.focus({ preventScroll: false });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    const inSearch = event.target === searchRef.current;
    if (inSearch) {
      if (event.key === "ArrowDown" && lastIndex >= 0) {
        event.preventDefault();
        focusEmoji(0);
      }
      return;
    }
    const moves: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS };
    if (event.key in moves) {
      event.preventDefault();
      const next = current + moves[event.key];
      if (next < 0) searchRef.current?.focus();
      else focusEmoji(Math.min(next, lastIndex));
    } else if (event.key === "Home") {
      event.preventDefault();
      focusEmoji(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusEmoji(lastIndex);
    }
  };

  const style: CSSProperties = { top: place.top, left: place.left, width: WIDTH, maxHeight: HEIGHT, transformOrigin: place.origin };

  let index = 0;
  return (
    <div ref={rootRef} className="emoji-picker" role="dialog" aria-labelledby={titleId} style={style} onKeyDown={onKeyDown}>
      <span id={titleId} className="sr-only">
        {t.chat.pickerLabel}
      </span>
      <input
        ref={searchRef}
        type="search"
        className="emoji-picker-search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        placeholder={t.chat.pickerSearch}
        aria-label={t.chat.pickerSearch}
        autoComplete="off"
        spellCheck={false}
        maxLength={40}
      />
      <div ref={gridRef} className="emoji-picker-body">
        {flat.length === 0 && (
          <p className="emoji-picker-none" role="status">
            {t.chat.pickerNone}
          </p>
        )}
        {sections.map((section) => (
          <section key={section.key} className="emoji-picker-section">
            {section.title && <h3 className="emoji-picker-heading">{section.title}</h3>}
            <div className="emoji-picker-grid">
              {section.emoji.map((emoji) => {
                const at = index++;
                return (
                  <button
                    key={`${section.key}-${emoji}`}
                    type="button"
                    className="emoji-picker-item"
                    data-index={at}
                    tabIndex={at === current ? 0 : -1}
                    onClick={() => onPick(emoji)}
                    onFocus={() => setActive(at)}
                  >
                    {emoji}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
