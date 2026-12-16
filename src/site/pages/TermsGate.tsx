import GdprActions from "@/components/settings/GdprActions";
import TermsAcceptance from "@/components/auth/TermsAcceptance";
import { getT, type Lang } from "@/i18n/dictionary";
import { currentTermsVersion } from "@/lib/terms";

/**
 * The screen a signed-in person who has not accepted the current terms sees in place of the app pages (the server
 * list, a server's chat, the settings and an invite). Export and deletion stay on it: the person's data is theirs
 * whether or not they accept. `acceptedVersion` is the version they accepted before, when there is one, and
 * changes the text from "welcome" to "the terms have changed".
 */
export default function TermsGate({ lang, acceptedVersion }: { lang: Lang; acceptedVersion: string | null }) {
  const { t } = getT(lang);

  return (
    <div className="page terms-gate">
      <header className="page-header">
        <h1 className="page-title">{t.termsGate.title}</h1>
        <p className="page-lede">{acceptedVersion ? t.termsGate.changed(acceptedVersion) : t.termsGate.lead}</p>
        <p className="terms-version">{t.termsGate.version(currentTermsVersion())}</p>
      </header>

      <TermsAcceptance version={currentTermsVersion()} />

      <p className="terms-data-lead">{t.termsGate.dataLead}</p>
      <GdprActions />
    </div>
  );
}
