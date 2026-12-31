// The chat client: the router and the states of every chat screen, in one tree. The page the person is on is the address bar
// (shims/location.ts), and each screen reads its data from /api/chat (data.ts), with `kind` in the answer saying what a Next page
// did with notFound(), redirect() and the second-factor and terms steps:
//   - a 401 (no session) goes to /chat-start?to=<path>, the way in of the chat origin, which signs the visitor in on the main origin;
//   - `redirect` replaces the address; `notFound` and an address that is none of the screens draw the missing page;
//   - `factorNeeded` goes round the same way in, except for an impersonated session (it can never hold a proof) and a way in that
//     finished a minute ago (`wayInJustRan`: going round again would loop), which draw the check on this origin;
//   - `termsNeeded` draws the terms screen; `banned` and `noAccess` draw their notices;
//   - router.refresh() reads /api/chat/me and the screen again.
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import SecondFactorGate from "@/components/auth/SecondFactorGate";
import TermsGateView from "@/components/auth/TermsGateView";
import { I18nProvider, useI18n } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import type { ChatMe, FactorNeeded, MessagesPage, ReportsPage, ServerPage, ServerSettingsPage, ServersPage, TermsNeeded } from "@/lib/chat-page-data/types";
import { isChatPath } from "@/lib/chat-origin";
import NotFound from "@/site/NotFound";
import BannedNotice from "@/site/pages/BannedNotice";
import { ReportsNoAccess } from "@/site/pages/ReportsView";
import { ServerSettingsNoAccess } from "@/site/pages/ServerSettingsView";
import { langOf } from "@/site/routes";
import { cleanPath, screenOf, useChatJson, type Screen } from "./data";
import type { loadE2eeClient } from "./e2ee-loader";
import ChatFrame from "./frame";
import { MessagesScreen, ReportsScreen, ServerScreen, ServerSettingsScreen, ServersScreen, ServerState, type OpenDevice } from "./screens";
import { setOwnedPaths, setPageLoader } from "./shims/location";
import { useRouter, usePathname, useSearchParams } from "./shims/navigation";

/** The title of every chat screen. */
export const TITLE = "TheCord";

/** The way in of the chat origin: /chat-start gives the browser a nonce and sends it on to the main origin, which signs the visitor in. */
export const signInAddress = (path: string) => `/chat-start?to=${encodeURIComponent(path)}`;

type Answer = ServersPage | ServerPage | ServerSettingsPage | ReportsPage | MessagesPage | FactorNeeded | TermsNeeded;

export interface ChatClientProps {
  /** The lazy loader of the e2ee client (e2ee-loader.ts); a test gives its own. */
  openE2ee: typeof loadE2eeClient;
  /** Leaves the app for a full page load; `location.assign` unless a test gives its own. */
  assign?: (href: string) => void;
}

const defaultAssign = (href: string) => window.location.assign(href);

export function ChatClient({ openE2ee, assign = defaultAssign }: ChatClientProps) {
  const pathname = usePathname();
  const lang = langOf(pathname);
  // The language and the title are the page's, set from here since the shell is one file for both languages
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = TITLE;
  }, [lang]);
  // An address of this origin that is none of the chat pages (the settings, the start page) is the server's to answer
  useEffect(() => {
    setOwnedPaths(isChatPath);
    return () => setOwnedPaths(null);
  }, []);
  return (
    <I18nProvider lang={lang}>
      <Screens openE2ee={openE2ee} assign={assign} />
    </I18nProvider>
  );
}

function Screens({ openE2ee, assign }: Required<ChatClientProps>) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const place = cleanPath(pathname) + (search ? `?${search}` : "");
  const screen = useMemo(() => screenOf(pathname, search ? `?${search}` : ""), [pathname, search]);

  const left = useRef(false);
  const signIn = () => {
    // Both reads of a page can answer 401 at once; the browser is sent once
    if (left.current) return;
    left.current = true;
    assign(signInAddress(place));
  };
  const meRead = useChatJson<ChatMe>("/api/chat/me", "me", signIn);
  const screenRead = useChatJson<Answer>(screen?.url ?? null, screen?.family ?? "", signIn);

  // router.refresh(): both reads again, what is on show stays until the new answers are in
  const { reload: reloadMe } = meRead;
  const { reload: reloadScreen } = screenRead;
  useEffect(() => setPageLoader(() => {
    reloadMe();
    reloadScreen();
  }), [reloadMe, reloadScreen]);

  const openDevice = useMemo<OpenDevice>(() => async (profile) => (await openE2ee()).open({ enabled: true, profile }), [openE2ee]);
  const lang = langOf(pathname);

  if (meRead.reading.status === "failed") return <Failed retry={meRead.reading.retry} />;
  if (meRead.reading.status === "loading") return <Waiting />;
  const me = meRead.reading.data;

  let body: ReactNode;
  if (!screen) body = <NotFound only={lang} />;
  else if (screenRead.reading.status === "failed") body = <Failed retry={screenRead.reading.retry} />;
  else if (screenRead.reading.status === "loading") body = <Waiting />;
  else body = <Answered screen={screen} answer={screenRead.reading.data} place={place} assign={assign} openDevice={openDevice} />;

  return (
    <ChatFrame lang={lang} me={me} openDevice={openDevice}>
      {body}
    </ChatFrame>
  );
}

/** What one screen's answer is: the screen, or the state that stands in its place. */
export function Answered({ screen, answer, place, assign, openDevice }: { screen: Screen; answer: Answer; place: string; assign: (href: string) => void; openDevice: OpenDevice }) {
  const { lang, t } = useI18n();
  switch (answer.kind) {
    case "factorNeeded":
      return <FactorStep answer={answer} place={place} assign={assign} />;
    case "termsNeeded":
      return <TermsGateView lang={lang} acceptedVersion={answer.acceptedVersion} currentVersion={answer.currentVersion} />;
    case "redirect":
      return <Redirect to={answer.target} />;
    case "banned":
      // A server on end-to-end encryption holds its row's id as its name: a person who is out has no key for the real one
      return <BannedNotice lang={lang} serverName={answer.nameSealed ? t.sealedChannels.serverNameLocked : answer.serverName} reason={answer.reason} />;
    case "noAccess":
      // The settings and the queue of reports have a no-access page of their own, as the pages always had
      if (screen.key === "serverSettings") return <ServerSettingsNoAccess lang={lang} />;
      if (screen.key === "serverReports") return <ReportsNoAccess lang={lang} site={false} />;
      return <ServerState kind="noAccess" />;
    case "notFound":
      return answer.what === "server" ? <ServerState kind="notFound" /> : <NotFound only={lang} />;
    case "ok":
      break;
  }
  if (screen.key === "serverSettings") return <ServerSettingsScreen data={answer as Extract<ServerSettingsPage, { kind: "ok" }>} serverId={screen.params.id} openDevice={openDevice} />;
  if (screen.key === "serverReports") return <ReportsScreen data={answer as Extract<ReportsPage, { kind: "ok" }>} serverId={screen.params.id} openDevice={openDevice} />;
  if (screen.key === "servers") return <ServersScreen data={answer as ServersPage} openDevice={openDevice} />;
  if (screen.key === "messages" || screen.key === "conversation") return <MessagesScreen data={answer as Extract<MessagesPage, { kind: "ok" }>} openDevice={openDevice} />;
  return <ServerScreen data={answer as Extract<ServerPage, { kind: "ok" }>} serverId={screen.params.id} openDevice={openDevice} />;
}

/**
 * The second-factor step of a page. On the chat origin the factor is shown once, on the main origin, and crosses with the ticket; a step
 * that is not "ok" here means the proof has run out or was never given, so the person goes round the way in, which renews it. The check
 * is drawn here for an impersonated session and for a way in that finished less than a minute ago (see wayInJustRan).
 */
function FactorStep({ answer, place, assign }: { answer: FactorNeeded; place: string; assign: (href: string) => void }) {
  const goesRound = !answer.impersonated && !answer.wayInJustRan;
  const sent = useRef(false);
  useEffect(() => {
    if (!goesRound || sent.current) return;
    sent.current = true;
    assign(signInAddress(place));
  }, [goesRound, assign, place]);
  if (goesRound) return <Waiting />;
  return <SecondFactorGate step={answer.step} totp={answer.totp} passkeys={answer.passkeys} impersonated={answer.impersonated} />;
}

/** `redirect()` of a Next page: the address is replaced, and the screen it names is read. */
function Redirect({ to }: { to: string }) {
  const router = useRouter();
  useEffect(() => router.replace(to), [router, to]);
  return <Waiting />;
}

function Waiting() {
  const lang = langOf(usePathname());
  return (
    <div className="state-page" role="status" aria-busy="true">
      <p className="state-text">{dictionary[lang].chatClient.loading}</p>
    </div>
  );
}

function Failed({ retry }: { retry: () => void }) {
  const lang = langOf(usePathname());
  const t = dictionary[lang].chatClient;
  return (
    <div className="state-page">
      <div className="state-card" role="alert">
        <p className="state-text">{t.failed}</p>
        <button type="button" className="btn" onClick={retry}>
          {t.retry}
        </button>
      </div>
    </div>
  );
}

export type { Lang };
