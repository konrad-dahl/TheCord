import ServerChatPage from "@/site/pages/ServerChatPage";
import { appPageMetadata } from "@/site/seo";

export const metadata = appPageMetadata;

export default function Page({ params }: { params: Promise<{ id: string; channelId: string }> }) {
  return <ServerChatPage lang="sv" params={params} />;
}
