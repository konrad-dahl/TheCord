import ReportPage from "@/site/pages/ReportPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.en.report;

export const metadata = pageMetadata("en", "report", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <ReportPage lang="en" />;
}
