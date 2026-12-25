"use client";

import { useEffect, useRef, useState } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { setBuildPinFrom } from "@/lib/build-pin";

/** What the service worker (public/chat-sw.js) says about the build the page came from. */
export type BuildState = "pinned" | "update" | "refused" | "unverified";

const WORKER_URL = "/chat-sw.js";
export const BUILD_MESSAGE = "thecord-build";
export const BUILD_STATUS = "thecord-build-status";
export const BUILD_ACCEPT = "thecord-build-accept";

/**
 * Registers the build-pinning worker and shows what it finds. The worker answers a changed bundle with a page of its own,
 * so the prompt here is for a person who has the chat open while a new build is published: the next file the page asks
 * for is refused, the worker says so, and nothing of the new build runs until they press the button. Mounted on the chat
 * origin only. Everything happens on a message from the worker or a press of the button; nothing is checked on a timer.
 */
export default function BuildGuard() {
  const { t } = useI18n();
  const [state, setState] = useState<BuildState | null>(null);
  const [accepting, setAccepting] = useState(false);
  const acceptingRef = useRef(false);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const worker = navigator.serviceWorker;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== BUILD_MESSAGE) return;
      setState(event.data.state as BuildState);
      // The pinned build, for the groups this client is in to compare (src/lib/e2ee/builds.ts)
      setBuildPinFrom(event.data);
      // The worker says "pinned" once it holds the new manifest, which is when a reload loads the new build
      if (event.data.state === "pinned" && acceptingRef.current) window.location.reload();
    };
    worker.addEventListener("message", onMessage);
    // The worker that controls the page answers when asked; a first visit has none until it has installed
    const ask = () => worker.controller?.postMessage({ type: BUILD_STATUS });
    worker.addEventListener("controllerchange", ask);
    void worker
      // the worker's scope is its own folder, the whole origin (Service-Worker-Allowed in next.config.ts)
      .register(WORKER_URL)
      .then(() => worker.ready)
      .then(ask)
      .catch(() => undefined);
    ask();
    return () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("controllerchange", ask);
    };
  }, []);

  if (state === "update") {
    return (
      <div className="build-guard" role="alertdialog" aria-labelledby="build-guard-title" aria-describedby="build-guard-body">
        <div className="build-guard-text">
          <strong id="build-guard-title">{t.buildGuard.updateTitle}</strong>
          <p id="build-guard-body">
            {t.buildGuard.updateBody} <span className="build-guard-limit">{t.buildGuard.webLimit}</span>
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={accepting}
          onClick={() => {
            acceptingRef.current = true;
            setAccepting(true);
            navigator.serviceWorker.controller?.postMessage({ type: BUILD_ACCEPT });
          }}
        >
          {t.buildGuard.updateButton}
        </button>
      </div>
    );
  }
  if (state === "refused") {
    return (
      <div className="build-guard build-guard-refused" role="alert">
        <Icon name="warning" size={18} />
        <div className="build-guard-text">
          <strong>{t.buildGuard.refusedTitle}</strong>
          <p>{t.buildGuard.refusedBody}</p>
        </div>
      </div>
    );
  }
  if (state === "unverified") {
    return (
      <p className="build-guard-note" role="status">
        <Icon name="warning" size={13} /> {t.buildGuard.unverifiedNotice}
      </p>
    );
  }
  return null;
}
