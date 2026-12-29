import LicencesPage from "@/site/pages/LicencesPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.en.licences;

export const metadata = pageMetadata("en", "licences", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <LicencesPage lang="en" />;
}
