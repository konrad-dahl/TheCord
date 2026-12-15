"use client";

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { placePicker, samePlace, type PickerPlace } from "@/lib/picker-place";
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

/** Where the picker goes now: against its button (see placePicker), in the part of the window that is visible. */
function placeAt(anchor: HTMLElement): PickerPlace {
  const rect = anchor.getBoundingClientRect();
  const view = window.visualViewport;
  return placePicker(rect, {
    width: window.innerWidth,
    height: window.innerHeight,
    visibleTop: view?.offsetTop,
    visibleBottom: view ? view.offsetTop + view.height : undefined,
  });
}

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

  // Against the button, and kept there: the list scrolling under it, the window resizing and the keyboard coming up move
  // the button, so the place is worked out again when one of those happens (never on a timer). A button that has left the
  // page takes the picker with it.
  const [place, setPlace] = useState(() => placeAt(anchor));
  useEffect(() => {
    const follow = () => {
      if (!anchor.isConnected) {
        onClose(false);
        return;
      }
      const next = placeAt(anchor);
      setPlace((prev) => (samePlace(prev, next) ? prev : next));
    };
    window.addEventListener("resize", follow);
    window.addEventListener("scroll", follow, true);
    window.visualViewport?.addEventListener("resize", follow);
    window.visualViewport?.addEventListener("scroll", follow);
    return () => {
      window.removeEventListener("resize", follow);
      window.removeEventListener("scroll", follow, true);
      window.visualViewport?.removeEventListener("resize", follow);
      window.visualViewport?.removeEventListener("scroll", follow);
    };
  }, [anchor, onClose]);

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

  const style: CSSProperties = {
    top: place.top,
    bottom: place.bottom,
    left: place.left,
    width: place.width,
    maxHeight: place.maxHeight,
    transformOrigin: place.origin,
  };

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
