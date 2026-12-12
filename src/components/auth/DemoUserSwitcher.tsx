"use client";

import { useRouter } from "next/navigation";
import { DEMO_SIGNED_OUT, DEMO_USERS } from "@/lib/auth-mode";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * Demo login: picks one of the invented users, or "signed out", by setting the demo_user cookie that
 * getAuthenticatedUser reads, then lets the server components render again as that user (a page the new
 * identity may not see leads on by itself: the app pages to the start page, the start page to the app).
 */
export default function DemoUserSwitcher({ current }: { current: string }) {
  const router = useRouter();
  const { t } = useI18n();

  return (
    <label className="header-user">
      <span className="header-user-label">{t.header.demoUser}</span>
      <select
        value={current}
        onChange={(event) => {
          document.cookie = `demo_user=${event.target.value}; path=/; SameSite=Lax`;
          router.refresh();
        }}
      >
        <option value={DEMO_SIGNED_OUT}>{t.header.demoSignedOut}</option>
        {DEMO_USERS.map((name) => (
          <option key={name} value={name}>
            {name === "dev" ? "Dev User" : name}
          </option>
        ))}
      </select>
    </label>
  );
}
