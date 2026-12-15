"use client";

import { useState } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { useBlocks } from "./BlocksProvider";
import BlockPrompt from "./BlockPrompt";
import ReportForm from "./ReportForm";

/** Which of the choices is on show: the two buttons, or the question or the form one of them leads to. */
export type SafetyMode = "menu" | "block" | "report";

interface SafetyChoicesProps {
  userId: string;
  name: string;
  /** The server the person was met in; none for a person met in a direct conversation, whose report goes to the site's owner. */
  serverId?: string | null;
  mode: SafetyMode;
  onMode: (mode: SafetyMode) => void;
  /** Close it all: after a block or a report, on Cancel and on Escape. */
  onClose: () => void;
}

/**
 * What a person's "more" button opens, in a member's row and in the bar of a conversation alike: Block (or Unblock when
 * the viewer has blocked them) and Report, and then the question before a block or the form of a report. The caller
 * holds the mode, so it knows when to move the focus back to its button.
 */
export default function SafetyChoices({ userId, name, serverId = null, mode, onMode, onClose }: SafetyChoicesProps) {
  const { t } = useI18n();
  const { blocked, unblock } = useBlocks();
  const [error, setError] = useState<string | null>(null);

  if (mode === "block") return <BlockPrompt userId={userId} name={name} onDone={onClose} />;
  if (mode === "report") {
    // No server in the request for a person met in a conversation: that is what sends the report to the site's owner
    const target = { kind: "user" as const, userId, ...(serverId ? { serverId } : {}) };
    return <ReportForm target={target} title={t.safety.reportUserTitle(name)} onDone={onClose} />;
  }

  const lift = async () => {
    setError(null);
    const failure = await unblock(userId);
    if (failure) setError(failure);
    else onClose();
  };

  return (
    <div
      className="member-safety-buttons"
      role="group"
      aria-label={t.safety.moreTitle(name)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {blocked.has(userId) ? (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void lift()}>
          {t.safety.unblock}
        </button>
      ) : (
        <button type="button" className="btn btn-ghost btn-sm btn-danger-quiet" onClick={() => onMode("block")}>
          <Icon name="ban" size={14} /> {t.safety.block}
        </button>
      )}
      <button type="button" className="btn btn-ghost btn-sm btn-danger-quiet" onClick={() => onMode("report")}>
        <Icon name="flag" size={14} /> {t.safety.report}
      </button>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
