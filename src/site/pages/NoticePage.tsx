import LegalDocument from "@/site/pages/LegalDocument";
import { legalDoc } from "@/i18n/legal-e2ee";
import { e2eeEnabled } from "@/lib/e2ee-server/flag";
import type { Lang } from "@/i18n/dictionary";

/** The notice-and-action page, in the language of the address. Public: it needs no sign-in. */
export default function NoticePage({ lang }: { lang: Lang }) {
  return <LegalDocument lang={lang} doc={legalDoc(lang, "notice", e2eeEnabled())} />;
}
