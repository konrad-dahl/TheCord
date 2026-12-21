import GdprActions from "@/components/settings/GdprActions";
import TermsAcceptance from "@/components/auth/TermsAcceptance";
import { getT, type Lang } from "@/i18n/dictionary";

/**
 * What the terms screen is made of, for the version the caller names: the server's page (`TermsGate`) reads it from the process, the
 * chat client from what /api/chat read. `acceptedVersion` is the version the person accepted before, when there is one, and changes the
 * text from "welcome" to "the terms have changed".
 */
export default function TermsGateView({ lang, acceptedVersion, currentVersion }: { lang: Lang; acceptedVersion: string | null; currentVersion: string }) {
  const { t } = getT(lang);

  return (
    <div className="page terms-gate">
      <header className="page-header">
        <h1 className="page-title">{t.termsGate.title}</h1>
        <p className="page-lede">{acceptedVersion ? t.termsGate.changed(acceptedVersion) : t.termsGate.lead}</p>
        <p className="terms-version">{t.termsGate.version(currentVersion)}</p>
      </header>

      <TermsAcceptance version={currentVersion} />

      <p className="terms-data-lead">{t.termsGate.dataLead}</p>
      <GdprActions />
    </div>
  );
}
