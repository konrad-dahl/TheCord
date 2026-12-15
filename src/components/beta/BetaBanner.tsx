import { getT, type Lang } from "@/i18n/dictionary";

/** The public notice of the closed beta, at the top of the start page and of the screen a non-tester gets. */
export default function BetaBanner({ lang }: { lang: Lang }) {
  const { t } = getT(lang);
  return (
    <div className="beta-banner" role="note">
      <strong>{t.landing.beta.banner}</strong>
    </div>
  );
}
