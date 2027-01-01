import GdprActions from "@/components/settings/GdprActions";
import Icon from "@/components/Icon";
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
    <div className="sf-page terms-gate">
      <div className="terms-gate-stack">
        <div className="sf-card">
          <header className="sf-head">
            <span className="sf-mark">
              <Icon name="file" size={22} />
            </span>
            <h1 className="sf-title">{t.termsGate.title}</h1>
            <p className="sf-lead">{acceptedVersion ? t.termsGate.changed(acceptedVersion) : t.termsGate.lead}</p>
            <p className="terms-version">{t.termsGate.version(currentVersion)}</p>
          </header>

          <TermsAcceptance version={currentVersion} />
        </div>

        {/* Within reach of somebody who does not accept, and folded, so that it never looks like the next step for somebody on the way in */}
        <details className="terms-data">
          <summary className="terms-data-lead">{t.termsGate.dataLead}</summary>
          <GdprActions />
        </details>
      </div>
    </div>
  );
}
