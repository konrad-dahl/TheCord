import HomePage from "@/site/pages/HomePage";
import { dictionary } from "@/i18n/dictionary";
import { pageMetadata } from "@/site/seo";

export const metadata = pageMetadata("en", "home", { title: "TheCord", description: dictionary.en.meta.description });

export default function Page() {
  return <HomePage lang="en" />;
}
