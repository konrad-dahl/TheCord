import ReportsPage from "@/site/pages/ReportsPage";
import { appPageMetadata } from "@/site/seo";

export const metadata = appPageMetadata;

export default function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ show?: string }>;
}) {
  return <ReportsPage lang="sv" params={params} searchParams={searchParams} />;
}
