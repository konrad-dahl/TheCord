import ReportsPage from "@/site/pages/ReportsPage";
import { appPageMetadata } from "@/site/seo";

export const metadata = appPageMetadata;

export default function Page({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  return <ReportsPage lang="en" searchParams={searchParams} />;
}
