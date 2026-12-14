import GuidelinesPage from "@/site/pages/GuidelinesPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.en.guidelines;

export const metadata = pageMetadata("en", "guidelines", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <GuidelinesPage lang="en" />;
}
