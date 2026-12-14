import LegalDocument from "@/site/pages/LegalDocument";
import { dictionary, type Lang } from "@/i18n/dictionary";

/** The privacy policy, in the language of the address. Public: it needs no sign-in. */
export default function PrivacyPage({ lang }: { lang: Lang }) {
  return <LegalDocument lang={lang} doc={dictionary[lang].privacy} />;
}
