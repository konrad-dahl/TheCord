import PrivacyPage from "@/site/pages/PrivacyPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.sv.privacy;

export const metadata = pageMetadata("sv", "privacy", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <PrivacyPage lang="sv" />;
}
