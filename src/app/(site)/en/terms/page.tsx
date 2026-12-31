import TermsPage from "@/site/pages/TermsPage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("en", "terms");

export const metadata = pageMetadata("en", "terms", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <TermsPage lang="en" />;
}
