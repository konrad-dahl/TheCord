import CodeCheckPage from "@/site/pages/CodeCheckPage";
import { codeCheckText } from "@/i18n/build-check";
import { pageMetadata } from "@/site/seo";

const text = codeCheckText.sv;

export const metadata = pageMetadata("sv", "codeCheck", { title: `${text.title} · TheCord`, description: text.description });

// The page reads the build this server was made from, so it is made for each request
export const dynamic = "force-dynamic";

export default function Page() {
  return <CodeCheckPage lang="sv" />;
}
