import LegalDocument from "@/site/pages/LegalDocument";
import { dictionary, type Lang } from "@/i18n/dictionary";

/** The accessibility statement, in the language of the address. Public: it needs no sign-in. */
export default function AccessibilityPage({ lang }: { lang: Lang }) {
  return <LegalDocument lang={lang} doc={dictionary[lang].accessibility} />;
}
