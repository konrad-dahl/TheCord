// The page of the screenshot check of the second-factor screens (e2e/second-factor.mjs): the set-up, the check, the ten-minute
// prompt and the settings section as the real components draw them, inside the header and footer of the site. `?view=` picks the
// screen and `?lang=` the language. The server's answers are stood in for by a fetch that returns a real QR picture.
import { createRoot } from "react-dom/client";
import Link from "next/link";
import ReverificationHost from "@/components/auth/ReverificationHost";
import SecondFactorGate from "@/components/auth/SecondFactorGate";
import TwoStepSettings from "@/components/settings/TwoStepSettings";
import Footer from "@/components/Footer";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";
import { qrSvg } from "@/lib/second-factor/qr";
import "@/styles/theme.scss";
import "./fonts.css";

const query = new URLSearchParams(window.location.search);
const view = query.get("view") ?? "verify";
const lang = query.get("lang") === "sv" ? "sv" : "en";
document.documentElement.lang = lang;

const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const setup = { secret, spacedSecret: secret.replace(/(.{4})/g, "$1 ").trim(), otpauthUrl: "otpauth://totp/TheCord:anna?secret=" + secret + "&issuer=TheCord", qrSvg: qrSvg("otpauth://totp/TheCord:anna?secret=" + secret + "&issuer=TheCord&digits=6&period=30") };
const codes = ["k3m9x-p2q7d", "h8w4t-z5n1c", "b6v2r-j9f3s", "y7a1e-u4g8l", "d5o0i-m3x6q", "t9c2n-w8k4h", "f1p7z-s5b3v", "r4j6a-e2y9u", "l8g3d-o1x7m", "n5q9k-c6t0w"];
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const wrongCode = query.get("wrong") === "1";
window.fetch = async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/api/servers/")) return reply(403, { error: "reverification_required" });
  if (url.endsWith("/totp/setup")) return reply(200, setup);
  if (url.endsWith("/totp/confirm")) return wrongCode ? reply(403, { error: "invalid_code" }) : reply(200, { backupCodes: codes });
  if (url.endsWith("/verify")) return reply(403, { error: "invalid_code" });
  return reply(404, {});
};

const keys = [
  { id: "p1", name: lang === "sv" ? "Bärbar dator" : "Work laptop", createdAt: "2026-12-01T10:00:00Z", lastUsedAt: "2026-12-18T08:30:00Z", backedUp: true },
  { id: "p2", name: "YubiKey 5C", createdAt: "2026-12-10T10:00:00Z", lastUsedAt: null, backedUp: false },
];

function Screen() {
  switch (view) {
    case "verify":
      return <SecondFactorGate step="verify" totp passkeys={0} />;
    case "verify-both":
      return <SecondFactorGate step="verify" totp passkeys={1} />;
    case "verify-passkey":
      return <SecondFactorGate step="verify" totp={false} passkeys={2} />;
    case "impersonated":
      return <SecondFactorGate step="verify" totp passkeys={0} impersonated />;
    case "enrol":
      return <SecondFactorGate step="enrol" totp={false} passkeys={0} />;
    case "settings":
      return (
        <div className="page">
          <TwoStepSettings totp backupCodesLeft={7} passkeys={keys} />
        </div>
      );
    case "settings-off":
      return (
        <div className="page">
          <TwoStepSettings totp={false} backupCodesLeft={0} passkeys={[]} />
        </div>
      );
    default:
      return null;
  }
}

createRoot(document.getElementById("root")!).render(
  <I18nProvider lang={lang}>
    <DebugProvider>
      <header className="header">
        <div className="header-container">
          <div className="header-nav">
            <Link href="/" className="header-brand">
              TheCord
            </Link>
          </div>
        </div>
      </header>
      {view.startsWith("dialog") && <ReverificationHost totp passkeys={view === "dialog-both" ? 1 : 0} />}
      <main className="layout-main">
        {view.startsWith("dialog") ? (
          <div className="page">
            <h1 className="page-title">{lang === "sv" ? "Inställningar" : "Settings"}</h1>
            <button type="button" id="open-dialog" className="btn btn-danger" onClick={() => void fetchWithReverification("/api/servers/s1", { method: "DELETE" })}>
              {lang === "sv" ? "Ta bort servern" : "Delete server"}
            </button>
          </div>
        ) : (
          <Screen />
        )}
      </main>
      <Footer signedIn />
    </DebugProvider>
  </I18nProvider>,
);
