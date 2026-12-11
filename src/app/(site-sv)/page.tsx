import HomePage from "@/site/pages/HomePage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

export const metadata = pageMetadata("sv", "home", { title: "TheCord", description: dictionary.sv.meta.description });

export default function Page() {
  return <HomePage lang="sv" />;
}
