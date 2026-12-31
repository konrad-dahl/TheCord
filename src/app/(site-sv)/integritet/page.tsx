import PrivacyPage from "@/site/pages/PrivacyPage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("sv", "privacy");

export const metadata = pageMetadata("sv", "privacy", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <PrivacyPage lang="sv" />;
}
