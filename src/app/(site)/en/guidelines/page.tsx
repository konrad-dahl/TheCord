import GuidelinesPage from "@/site/pages/GuidelinesPage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("en", "guidelines");

export const metadata = pageMetadata("en", "guidelines", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <GuidelinesPage lang="en" />;
}
