import MessagesPage from "@/site/pages/MessagesPage";
import { appPageMetadata } from "@/site/seo";

export const metadata = appPageMetadata;

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return <MessagesPage lang="sv" params={params} />;
}
