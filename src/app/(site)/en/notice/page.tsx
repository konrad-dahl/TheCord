import NoticePage from "@/site/pages/NoticePage";
import { legalDoc } from "@/i18n/legal";
import { pageMetadata } from "@/site/seo";

const doc = legalDoc("en", "notice");

export const metadata = pageMetadata("en", "notice", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <NoticePage lang="en" />;
}
