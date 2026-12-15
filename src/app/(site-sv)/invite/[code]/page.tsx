import InviteLegacyPage from "@/site/pages/InviteLegacyPage";
import { appPageMetadata } from "@/site/seo";

export const metadata = appPageMetadata;

export default function Page({ params }: { params: Promise<{ code: string }> }) {
  return <InviteLegacyPage lang="sv" params={params} />;
}
