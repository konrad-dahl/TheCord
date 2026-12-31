import GuidelinesPage from "@/site/pages/GuidelinesPage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("sv", "guidelines");

export const metadata = pageMetadata("sv", "guidelines", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <GuidelinesPage lang="sv" />;
}
