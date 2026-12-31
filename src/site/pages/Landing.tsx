import RefusedSignIn from "@/components/auth/RefusedSignIn";
import LoginButton from "@/components/auth/LoginButton";
import Link from "next/link";
import Icon from "@/components/Icon";
import { getT, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";
import RichText from "@/site/RichText";
import BetaBanner from "@/components/beta/BetaBanner";
import TesterSignIn from "@/components/beta/TesterSignIn";
import WaitlistForm from "@/components/beta/WaitlistForm";
import LandingSample from "@/site/pages/LandingSample";
import BetaClosedScreen from "@/site/pages/BetaClosedScreen";

// The steps and the table of who may do what live in the dictionary (src/i18n/dictionary.ts). The table is
// read from src/lib/rbac.ts, columns in this order: owner, moderator, guest.
const roles = ["OWNER", "MODERATOR", "GUEST"] as const;

/**
 * What TheCord is and who may do what: the start page for a visitor, and the About page for a person who is signed in.
 * `refused` is a Clerk session the app could not connect to an account; the page then says so and offers a sign-out.
 * `closed` is the closed beta (BETA_CLOSED, src/lib/beta.ts): a visitor then gets the banner and the newsletter sign-up with a
 * small tester sign-in link and no other way into Clerk, and `turnedAway` is a signed-in person who is not a tester, who gets the
 * plain screen with a sign-out button in place of the page; `hasData` says that this person has an account. `encrypted` is the
 * service's switch (E2EE_ENABLED): the line about the encryption is shown only while it is on.
 */
export default function Landing({
  lang,
  signedIn,
  refused,
  closed = false,
  turnedAway = false,
  hasData = false,
  encrypted = false,
}: {
  lang: Lang;
  signedIn: boolean;
  refused: boolean;
  closed?: boolean;
  turnedAway?: boolean;
  hasData?: boolean;
  encrypted?: boolean;
}) {
  const { t } = getT(lang);
  const { steps, abilities } = t.landing;

  if (turnedAway) return <BetaClosedScreen lang={lang} hasData={hasData} />;
  const visitorClosed = closed && !signedIn && !refused;

  return (
    <div className="landing">
      {visitorClosed && <BetaBanner lang={lang} />}
      <section className="landing-hero">
        <div className="landing-hero-text">
          <h1 className="landing-title">{t.landing.title}</h1>
          <p className="landing-lead">
            {t.landing.lead}
          </p>
          {encrypted && (
            <p className="landing-lead">
              <RichText lang={lang} text={t.landing.encrypted} />
            </p>
          )}
          <div className="landing-cta">
            {signedIn ? (
              <Link href={pathTo(lang, "servers")} className="btn">
                {t.landing.continue}
              </Link>
            ) : refused ? (
              <RefusedSignIn />
            ) : visitorClosed ? (
              <div className="landing-beta">
                <p className="landing-lead">{t.landing.beta.lead}</p>
                <WaitlistForm />
                <TesterSignIn />
              </div>
            ) : (
              <div className="landing-signin">
                <LoginButton />
                <p className="landing-consent">
                  <RichText lang={lang} text={t.landing.consent} />
                </p>
              </div>
            )}
            <p className="landing-note">
              {t.landing.note}
            </p>
          </div>
        </div>

        <LandingSample lang={lang} />
      </section>

      <section className="landing-section" aria-labelledby="landing-how">
        <div className="landing-section-inner">
          <h2 id="landing-how" className="landing-section-title">{t.landing.howTitle}</h2>
          <ol className="landing-steps">
            {steps.map((step, index) => (
              <li key={step.title} className="landing-step">
                <span className="landing-step-number">{index + 1}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="landing-section" aria-label={t.landing.tableCaption}>
        <div className="landing-section-inner">
          <div className="roles-card">
            <table className="roles-table">
              <caption>{t.landing.tableCaption}</caption>
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr-only">{t.landing.tableAction}</span>
                  </th>
                  {roles.map((role) => (
                    <th key={role} scope="col" className="role-label">
                      {t.common.roles[role]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {abilities.map(({ action, allowed }) => (
                  <tr key={action}>
                    <th scope="row">{action}</th>
                    {allowed.map((yes, index) => (
                      <td key={roles[index]}>
                        {yes ? (
                          <>
                            <Icon name="check" size={18} />
                            <span className="sr-only">{t.common.yes}</span>
                          </>
                        ) : (
                          <span className="sr-only">{t.common.no}</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="landing-section" aria-labelledby="landing-where">
        <div className="landing-section-inner">
          <h2 id="landing-where" className="landing-section-title">{t.landing.whereTitle}</h2>
          <p className="landing-where">
            <RichText lang={lang} text={t.landing.where} />
          </p>
        </div>
      </section>
    </div>
  );
}
