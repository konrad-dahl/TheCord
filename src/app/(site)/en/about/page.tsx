import AboutPage from "@/site/pages/AboutPage";
import { dictionary } from "@/i18n/dictionary";
import { routes } from "@/site/routes";
import { pageMetadata } from "@/site/seo";

// The page repeats the home page's text, so its canonical address is the home page (and it is left out of the sitemap).
export const metadata = pageMetadata("en", { en: routes.en.home, sv: routes.sv.home }, { title: "TheCord", description: dictionary.en.meta.description });

export default function Page() {
  return <AboutPage lang="en" />;
}
