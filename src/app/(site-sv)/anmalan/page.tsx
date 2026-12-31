import NoticePage from "@/site/pages/NoticePage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("sv", "notice");

export const metadata = pageMetadata("sv", "notice", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <NoticePage lang="sv" />;
}
