import ServerSettingsPage from "@/site/pages/ServerSettingsPage";
import { appPageMetadata } from "@/site/seo";

export const metadata = appPageMetadata;

export default function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ before?: string }>;
}) {
  return <ServerSettingsPage lang="en" params={params} searchParams={searchParams} />;
}
