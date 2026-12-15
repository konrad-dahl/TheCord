import ServerChatPage from "@/site/pages/ServerChatPage";
import { appPageMetadata } from "@/site/seo";

export const metadata = appPageMetadata;

export default function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; channelId: string }>;
  searchParams: Promise<{ m?: string | string[] }>;
}) {
  return <ServerChatPage lang="en" params={params} searchParams={searchParams} />;
}
