import InvitePage from "@/site/pages/InvitePage";
import { appPageMetadata } from "@/site/seo";

export const metadata = appPageMetadata;

export default function Page({ params }: { params: Promise<{ code: string }> }) {
  return <InvitePage lang="en" params={params} />;
}
