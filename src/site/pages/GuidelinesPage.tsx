import LegalDocument from "@/site/pages/LegalDocument";
import { legalDoc } from "@/i18n/legal-e2ee";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import type { Lang } from "@/i18n/dictionary";

/** The guidelines text, in the language of the address; the text of the encrypted service once its switch is on. Public: it needs no sign-in. */
export default function GuidelinesPage({ lang }: { lang: Lang }) {
  return <LegalDocument lang={lang} doc={legalDoc(lang, "guidelines", e2eeEnabled())} />;
}
