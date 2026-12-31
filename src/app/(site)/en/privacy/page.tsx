import PrivacyPage from "@/site/pages/PrivacyPage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("en", "privacy");

export const metadata = pageMetadata("en", "privacy", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <PrivacyPage lang="en" />;
}
