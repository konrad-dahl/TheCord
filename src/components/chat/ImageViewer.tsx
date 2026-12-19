"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { splitName, type AttachmentWire } from "@/lib/attachments";
import { useAttachmentSource } from "./SealedFiles";

/** How far a swipe has to go, in px, to close the viewer, and how fast (px per ms) a short swipe has to be. */
const DISMISS_DISTANCE = 96;
const DISMISS_VELOCITY = 0.5;
/** A press that moves less than this is a tap, not a swipe. */
const DRAG_SLOP = 8;
const EXIT_MS = 170;
const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A picture of a message at the size of the screen. It closes with Escape, with a tap on the dark area around the
 * picture, with the close button, and with a swipe up or down: while the finger is down the picture follows it one to
 * one and the backdrop fades with the distance, and on release a swipe that went far enough or fast enough carries
 * the picture off the screen, and a short one springs back. A viewer opened on a message with more than one picture
 * steps through them with the arrow keys and the two buttons.
 *
 * It is a dialog on the body (a portal), so the panels that slide on a phone, and the `inert` they set on the one that
 * is out of view, do not touch it. The focus goes to the close button and comes back to the thumbnail that opened it;
 * Tab stays inside. While it is open it owns the keyboard: no key reaches the page behind it.
 */
export default function ImageViewer({
  images,
  startId,
  opener,
  onClose,
}: {
  images: readonly AttachmentWire[];
  startId: string;
  /** The thumbnail that was pressed: it gets the focus back when the viewer closes. */
  opener: HTMLElement | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [index, setIndex] = useState(() => Math.max(0, images.findIndex((image) => image.id === startId)));
  const current = images[Math.min(index, images.length - 1)];

  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const figureRef = useRef<HTMLElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number; lastY: number; lastTime: number; velocity: number; dy: number; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const step = useCallback(
    (by: number) => setIndex((i) => Math.min(Math.max(i + by, 0), images.length - 1)),
    [images.length],
  );

  /** Close now, with no animation: for the keyboard, which is used often and has nothing to follow. */
  const closeNow = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    onCloseRef.current();
  }, []);

  /** Close with a short exit: the picture and the backdrop leave. `toward` is the way a swipe was going (0 for a tap). */
  const closeAnimated = useCallback((toward: 0 | 1 | -1, from = 0) => {
    if (closing.current) return;
    const figure = figureRef.current;
    const backdrop = backdropRef.current;
    if (!figure || !backdrop || typeof figure.animate !== "function" || reducedMotion()) {
      closeNow();
      return;
    }
    closing.current = true;
    const options: KeyframeAnimationOptions = { duration: EXIT_MS, easing: EASE_OUT, fill: "forwards" };
    const shown = backdrop.style.opacity ? Number(backdrop.style.opacity) : 1;
    figure.animate(
      toward === 0
        ? [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(0.97)" }]
        : [
            { transform: `translate3d(0, ${from}px, 0)` },
            { transform: `translate3d(0, ${toward * window.innerHeight}px, 0)` },
          ],
      options,
    );
    backdrop.animate([{ opacity: shown }, { opacity: 0 }], options).finished.then(
      () => onCloseRef.current(),
      () => onCloseRef.current(),
    );
  }, [closeNow]);

  // The keyboard belongs to the viewer while it is open
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        closeNow();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        step(event.key === "ArrowRight" ? 1 : -1);
      } else if (event.key === "Tab") {
        const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]") ?? [])];
        if (focusable.length === 0) return;
        const at = focusable.indexOf(document.activeElement as HTMLElement);
        const next = event.shiftKey ? (at <= 0 ? focusable.length - 1 : at - 1) : at === -1 || at === focusable.length - 1 ? 0 : at + 1;
        event.preventDefault();
        focusable[next].focus();
      }
    };
    // In the capture phase on the window, so nothing under the viewer (the panels' Escape, the channel keys) hears it first
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [closeNow, step]);

  // The focus goes in and, when the viewer closes, back to what opened it
  useEffect(() => {
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, [opener]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || closing.current || (event.target as HTMLElement).closest("button, a")) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, lastY: event.clientY, lastTime: event.timeStamp, velocity: 0, dy: 0, moved: false };
    swallowClick.current = false;
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = drag.current;
    const figure = figureRef.current;
    const backdrop = backdropRef.current;
    if (!gesture || event.pointerId !== gesture.id || !figure || !backdrop) return;

    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.moved) {
      if (Math.abs(dx) < DRAG_SLOP && Math.abs(dy) < DRAG_SLOP) return;
      // Sideways is not this gesture's: it is left alone (a page zoomed in pans that way)
      if (Math.abs(dx) > Math.abs(dy)) {
        drag.current = null;
        return;
      }
      gesture.moved = true;
      stageRef.current?.setPointerCapture(event.pointerId);
      // While the finger is down the picture is the finger: no transition, a write straight to the element, no render
      figure.style.transition = "none";
      backdrop.style.transition = "none";
    }

    const elapsed = Math.max(event.timeStamp - gesture.lastTime, 1);
    gesture.velocity = 0.8 * ((event.clientY - gesture.lastY) / elapsed) + 0.2 * gesture.velocity;
    gesture.lastY = event.clientY;
    gesture.lastTime = event.timeStamp;
    gesture.dy = dy;
    figure.style.transform = `translate3d(0, ${dy}px, 0)`;
    backdrop.style.opacity = String(Math.max(1 - Math.abs(dy) / (window.innerHeight * 0.5), 0.15));
  };

  /** Let go: a swipe that went far or fast enough leaves, a short one goes back where it was. */
  const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const gesture = drag.current;
    drag.current = null;
    if (!gesture || event.pointerId !== gesture.id || !gesture.moved) return;
    swallowClick.current = true;

    const figure = figureRef.current;
    const backdrop = backdropRef.current;
    if (!cancelled && (Math.abs(gesture.dy) > DISMISS_DISTANCE || Math.abs(gesture.velocity) > DISMISS_VELOCITY)) {
      const toward = gesture.dy === 0 ? (gesture.velocity > 0 ? 1 : -1) : gesture.dy > 0 ? 1 : -1;
      closeAnimated(toward, gesture.dy);
      return;
    }
    // Back to rest: the stylesheet's transition carries it, and a new press can catch it on the way
    if (figure) {
      figure.style.transition = "";
      figure.style.transform = "";
    }
    if (backdrop) {
      backdrop.style.transition = "";
      backdrop.style.opacity = "";
    }
  };

  const onStageClick = (event: React.MouseEvent<HTMLDivElement>) => {
    // The click that ends a swipe is not a tap on the backdrop
    if (swallowClick.current) {
      swallowClick.current = false;
      return;
    }
    if (event.target === event.currentTarget) closeAnimated(0);
  };

  if (!current) return null;
  const name = splitName(current.name, 10);

  return createPortal(
    <div ref={dialogRef} className="viewer" role="dialog" aria-modal="true" aria-label={t.chat.viewerLabel(current.name)}>
      <div ref={backdropRef} className="viewer-backdrop" />
      <div
        ref={stageRef}
        className="viewer-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => onPointerEnd(e, false)}
        onPointerCancel={(e) => onPointerEnd(e, true)}
        onClick={onStageClick}
      >
        <figure ref={figureRef} className="viewer-figure">
          <ViewerPicture key={current.id} image={current} />
        </figure>
      </div>

      <div className="viewer-bar">
        <p className="viewer-title" title={current.name}>
          <span className="file-name">
            <span className="file-name-start">{name.start}</span>
            {name.end && <span className="file-name-end">{name.end}</span>}
          </span>
          {images.length > 1 && <span className="viewer-count">{t.chat.viewerCount(index + 1, images.length)}</span>}
        </p>
        <ViewerDownload file={current} label={t.chat.viewerDownload} />
        <button ref={closeRef} type="button" className="viewer-button" onClick={() => closeAnimated(0)} title={t.chat.viewerClose} aria-label={t.chat.viewerClose}>
          <Icon name="x" size={22} />
        </button>
      </div>

      {images.length > 1 && (
        <>
          <button type="button" className="viewer-button viewer-step viewer-prev" onClick={() => step(-1)} disabled={index === 0} title={t.chat.viewerPrevious} aria-label={t.chat.viewerPrevious}>
            <Icon name="chevron-left" size={24} />
          </button>
          <button type="button" className="viewer-button viewer-step viewer-next" onClick={() => step(1)} disabled={index === images.length - 1} title={t.chat.viewerNext} aria-label={t.chat.viewerNext}>
            <Icon name="chevron-right" size={24} />
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

/** The picture on show: from the attachments route, or opened on this device when the channel is encrypted. */
function ViewerPicture({ image }: { image: AttachmentWire }) {
  const { src } = useAttachmentSource(image);
  // The bytes come from the attachments route (or the device), which ask who may read them; nothing here for Next's image loader to do
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src ?? undefined} alt={image.name} draggable={false} />;
}

function ViewerDownload({ file, label }: { file: AttachmentWire; label: string }) {
  const { src } = useAttachmentSource(file, true);
  return (
    <a className="viewer-button" href={src ?? undefined} download={file.name} title={label} aria-label={label}>
      <Icon name="download" size={20} />
    </a>
  );
}
