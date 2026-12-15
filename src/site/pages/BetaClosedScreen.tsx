import BetaBanner from "@/components/beta/BetaBanner";
import WaitlistForm from "@/components/beta/WaitlistForm";
import SignOutButton from "@/components/auth/SignOutButton";
import { getT, type Lang } from "@/i18n/dictionary";

/**
 * What a signed-in person who is not a tester sees in place of every page while BETA_CLOSED is on (src/lib/beta.ts): the
 * banner, a plain explanation, a sign-out button and the newsletter form. Nothing of the app is loaded behind it.
 */
export default function BetaClosedScreen({ lang }: { lang: Lang }) {
  const { t } = getT(lang);
  return (
    <div className="page beta-closed">
      <BetaBanner lang={lang} />
      <header className="page-header">
        <h1 className="page-title">{t.landing.beta.closedTitle}</h1>
        <p className="page-lede">{t.landing.beta.closedText}</p>
      </header>
      <div className="beta-closed-actions">
        <SignOutButton />
      </div>
      <WaitlistForm />
    </div>
  );
}
