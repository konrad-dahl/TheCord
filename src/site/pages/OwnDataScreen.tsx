import type { User } from "@prisma/client";
import { SuspensionFacts } from "@/site/pages/SuspendedScreen";
import GdprActions from "@/components/settings/GdprActions";
import ReverificationHost from "@/components/auth/ReverificationHost";
import SignOutButton from "@/components/auth/SignOutButton";
import { factorStatus } from "@/lib/second-factor/store";
import { getT, type Lang } from "@/i18n/dictionary";

/**
 * The settings address of a person with an account who is let nowhere else: their account is suspended (src/lib/suspension.ts),
 * or the closed beta turned them away (src/lib/beta.ts). It holds their data, to download or delete, and nothing else of the
 * app. The page it stands in has asked for the second factor first.
 */
export default async function OwnDataScreen({ lang, user, suspended = false }: { lang: Lang; user: User; suspended?: boolean }) {
  const { t } = getT(lang);
  const factors = await factorStatus(user.id);
  return (
    <div className="page settings-page own-data-page">
      <header className="page-header">
        <h1 className="page-title">{t.settings.title}</h1>
        <p className="page-lede">{suspended ? t.suspension.data : t.settings.offListLead}</p>
      </header>

      <div className="settings-main">
        {suspended && (
          <section className="settings-section" aria-labelledby="settings-suspension">
            <h2 id="settings-suspension" className="settings-heading">{t.suspension.title}</h2>
            <div className="settings-body">
              <SuspensionFacts lang={lang} user={user} className="gdpr-text" />
            </div>
          </section>
        )}
        <GdprActions away={suspended ? "suspended" : "offList"} />
        <div className="own-data-signout">
          <SignOutButton />
        </div>
      </div>
      {/* The frame mounts the prompt of the ten-minute rule for a person it shows as signed in, and this one is not */}
      <ReverificationHost totp={factors.totp} passkeys={factors.passkeys} />
    </div>
  );
}
