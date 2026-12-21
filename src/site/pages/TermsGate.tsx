import TermsGateView from "@/components/auth/TermsGateView";
import type { Lang } from "@/i18n/dictionary";
import { currentTermsVersion } from "@/lib/terms";

/**
 * The screen a signed-in person who has not accepted the current terms sees in place of the app pages (the server
 * list, a server's chat, the settings and an invite). Export and deletion stay on it: the person's data is theirs
 * whether or not they accept. `acceptedVersion` is the version they accepted before, when there is one, and
 * changes the text from "welcome" to "the terms have changed". The chat client draws the same view from the version /api/chat sends.
 */
export default function TermsGate({ lang, acceptedVersion }: { lang: Lang; acceptedVersion: string | null }) {
  return <TermsGateView lang={lang} acceptedVersion={acceptedVersion} currentVersion={currentTermsVersion()} />;
}
