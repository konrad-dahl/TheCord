import PrivacyPage from "@/site/pages/PrivacyPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.en.privacy;

export const metadata = pageMetadata("en", "privacy", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <PrivacyPage lang="en" />;
}
