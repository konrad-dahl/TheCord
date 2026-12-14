import TermsPage from "@/site/pages/TermsPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.sv.terms;

export const metadata = pageMetadata("sv", "terms", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <TermsPage lang="sv" />;
}
