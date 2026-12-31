import TermsPage from "@/site/pages/TermsPage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("sv", "terms");

export const metadata = pageMetadata("sv", "terms", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <TermsPage lang="sv" />;
}
