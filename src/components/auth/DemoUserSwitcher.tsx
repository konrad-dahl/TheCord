"use client";

import { useRouter } from "next/navigation";
import { DEMO_USERS } from "@/lib/auth-mode";

/**
 * Demo login: picks one of the invented users by setting the demo_user cookie that
 * getAuthenticatedUser reads, then lets the server components render again as that user.
 */
export default function DemoUserSwitcher({ current }: { current: string }) {
  const router = useRouter();

  return (
    <label className="header-user">
      <span className="header-user-label">Demo user</span>
      <select
        value={current}
        onChange={(event) => {
          document.cookie = `demo_user=${event.target.value}; path=/; SameSite=Lax`;
          router.refresh();
        }}
      >
        {DEMO_USERS.map((name) => (
          <option key={name} value={name}>
            {name === "dev" ? "Dev User" : name}
          </option>
        ))}
      </select>
    </label>
  );
}
