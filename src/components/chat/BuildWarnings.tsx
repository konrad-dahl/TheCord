"use client";

import { useI18n } from "@/i18n/I18nProvider";

/** How a member's build differs from this client's (the same three the device names, src/lib/e2ee/builds.ts). */
export type BuildMismatch = "key" | "unknown" | "behind";

export interface NamedBuildWarning {
  userId: string;
  name: string;
  kind: BuildMismatch;
}

const ORDER: BuildMismatch[] = ["key", "unknown", "behind"];

/**
 * Members whose client reported a build that does not match this client's pinned one (src/lib/e2ee/builds.ts), one line per kind of
 * mismatch with the people it concerns. The two that can mean a tampered client are an alert; an older build is a status note.
 */
export default function BuildWarnings({ warnings }: { warnings: NamedBuildWarning[] }) {
  const { t } = useI18n();
  if (warnings.length === 0) return null;
  const grave = warnings.some((w) => w.kind !== "behind");
  return (
    <div className={`build-warning${grave ? " build-warning-grave" : ""}`} role={grave ? "alert" : "status"} data-build-warning>
      <strong>{t.buildCheck.title}</strong>
      <ul>
        {ORDER.map((kind) => {
          const named = warnings.filter((w) => w.kind === kind);
          if (named.length === 0) return null;
          const names = named.length > 3 ? t.buildCheck.several(named.length) : named.map((w) => w.name).join(", ");
          return (
            <li key={kind} data-build-warning-kind={kind}>
              {t.buildCheck[kind](names)}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
