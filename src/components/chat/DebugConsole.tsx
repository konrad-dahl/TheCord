"use client";

import { useDebug } from "@/contexts/DebugContext";
import { useEffect, useState } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";

export default function DebugConsole() {
  const { isDebug, latestAction } = useDebug();
  const { t } = useI18n();
  const [mounted, setMounted] = useState(false);

  // Prevent hydration mismatch
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  if (!mounted || !isDebug) {
    return null;
  }

  // Show placeholder if no action yet
  if (!latestAction) {
    return (
      <div className="debug-console debug-console-idle">
        <div className="debug-console-header">
          <span className="debug-console-dot" aria-hidden="true" />
          <span className="debug-console-endpoint">{t.debug.active}</span>
        </div>
        <div className="debug-console-message">
          {t.debug.waiting}
        </div>
      </div>
    );
  }

  // Show latest action
  const isSuccess = latestAction.status >= 200 && latestAction.status < 300;
  const statusClass = isSuccess ? "debug-console-success" : "debug-console-error";

  return (
    <div className={`debug-console ${statusClass}`}>
      <div className="debug-console-header">
        <span className="debug-console-dot" aria-hidden="true" />
        <span className="debug-console-method">{latestAction.method}</span>
        <span className="debug-console-endpoint">{latestAction.endpoint}</span>
        <span className="debug-console-status">
          <Icon name="arrow-right" size={12} /> {latestAction.status}
        </span>
      </div>
      <div className="debug-console-message">{latestAction.message}</div>
    </div>
  );
}
