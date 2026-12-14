import GuidelinesPage from "@/site/pages/GuidelinesPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.sv.guidelines;

export const metadata = pageMetadata("sv", "guidelines", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <GuidelinesPage lang="sv" />;
}
