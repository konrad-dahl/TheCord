import ReportPage from "@/site/pages/ReportPage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("sv", "report");

export const metadata = pageMetadata("sv", "report", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <ReportPage lang="sv" />;
}
