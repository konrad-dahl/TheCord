import NoticePage from "@/site/pages/NoticePage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.sv.notice;

export const metadata = pageMetadata("sv", "notice", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <NoticePage lang="sv" />;
}
