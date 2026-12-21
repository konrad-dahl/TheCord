import BetaBanner from "@/components/beta/BetaBanner";
import WaitlistForm from "@/components/beta/WaitlistForm";
import SignOutButton from "@/components/auth/SignOutButton";
import Icon from "@/components/Icon";
import { getT, type Lang } from "@/i18n/dictionary";

/**
 * What a signed-in person who is not a tester sees in place of every page while BETA_CLOSED is on (src/lib/beta.ts): the
 * banner, a plain explanation, a sign-out button and the newsletter form. Nothing of the app is loaded behind it.
 */
export default function BetaClosedScreen({ lang }: { lang: Lang }) {
  const { t } = getT(lang);
  return (
    <div className="beta-closed">
      <BetaBanner lang={lang} />
      <div className="state-page">
        <div className="state-card">
          <span className="state-icon">
            <Icon name="lock" size={22} />
          </span>
          <h1 className="state-title">{t.landing.beta.closedTitle}</h1>
          <p className="state-text">{t.landing.beta.closedText}</p>
          <div className="beta-closed-actions">
            <SignOutButton />
          </div>
        </div>
      </div>
      <WaitlistForm />
    </div>
  );
}
