import ReportPage from "@/site/pages/ReportPage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.sv.report;

export const metadata = pageMetadata("sv", "report", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <ReportPage lang="sv" />;
}
