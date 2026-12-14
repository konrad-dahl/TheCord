import AccessibilityPage from "@/site/pages/AccessibilityPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.en.accessibility;

export const metadata = pageMetadata("en", "accessibility", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <AccessibilityPage lang="en" />;
}
