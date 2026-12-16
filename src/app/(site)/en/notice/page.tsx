import NoticePage from "@/site/pages/NoticePage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

const doc = dictionary.en.notice;

export const metadata = pageMetadata("en", "notice", { title: `${doc.title} · TheCord`, description: doc.description });

export default function Page() {
  return <NoticePage lang="en" />;
}
