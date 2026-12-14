import AccessibilityPage from "@/site/pages/AccessibilityPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.sv.accessibility;

export const metadata = pageMetadata("sv", "accessibility", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <AccessibilityPage lang="sv" />;
}
