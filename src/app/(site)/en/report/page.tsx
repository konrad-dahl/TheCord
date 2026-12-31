import ReportPage from "@/site/pages/ReportPage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("en", "report");

export const metadata = pageMetadata("en", "report", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <ReportPage lang="en" />;
}
