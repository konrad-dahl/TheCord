import LegalDocument from "@/site/pages/LegalDocument";
import { legalDoc } from "@/i18n/legal";
import type { Lang } from "@/i18n/dictionary";

/** The privacy text, in the language of the address. Public: it needs no sign-in. */
export default function PrivacyPage({ lang }: { lang: Lang }) {
  return <LegalDocument lang={lang} doc={legalDoc(lang, "privacy")} />;
}
