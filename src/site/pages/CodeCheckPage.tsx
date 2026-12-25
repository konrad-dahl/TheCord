import OutsideCheckLine from "@/components/OutsideCheckLine";
import { codeCheckText } from "@/i18n/build-check";
import type { Lang } from "@/i18n/dictionary";
import { BUILD_VERIFICATION_URL, README_BUILD_KEY_URL } from "@/lib/build-key";
import { readCodeCheckFacts } from "@/lib/code-check-facts";

const RUNS_URL = "https://github.com/konrad-dahl/TheCord/actions/workflows/outside-check.yml";

/**
 * The public page that says how the chat's code is checked (docs/build-verification.md, "The outside check"): the address the
 * code comes from, the commit, the build and its fingerprint, how anyone checks it, when it was last checked from outside, and what
 * this cannot do. No sign-in is needed. What the server says about itself is labelled as its own word.
 */
export default async function CodeCheckPage({ lang }: { lang: Lang }) {
  const t = codeCheckText[lang];
  const facts = await readCodeCheckFacts();
  const tab = lang === "sv" ? "(öppnas i en ny flik)" : "(opens in a new tab)";
  return (
    <div className="page legal code-check">
      <header className="page-header">
        <h1 className="page-title">{t.title}</h1>
        <p className="legal-applies">{t.lead}</p>
      </header>

      <section className="settings-section" aria-labelledby="code-check-facts">
        <h2 id="code-check-facts" className="settings-heading">
          {t.facts.title}
        </h2>
        <div className="settings-body legal-body">
          {facts.commit ? (
            <dl className="code-check-facts" data-code-check-facts>
              <div>
                <dt>{t.facts.address}</dt>
                <dd data-code-check-address>
                  <code>{facts.address}</code>
                </dd>
              </div>
              <div>
                <dt>{t.facts.commit}</dt>
                <dd data-code-check-commit>
                  <code>{facts.commit}</code>
                </dd>
              </div>
              <div>
                <dt>{t.facts.build}</dt>
                <dd data-code-check-build>
                  <code>{facts.sequence}</code>
                  {facts.builtAt ? `, ${t.facts.buildTime(facts.builtAt)}` : ""}
                </dd>
              </div>
              <div>
                <dt>{t.facts.fingerprint}</dt>
                <dd data-code-check-fingerprint>
                  <code>{facts.buildFingerprint}</code>
                </dd>
              </div>
              <div>
                <dt>{t.facts.keyFingerprint}</dt>
                <dd data-code-check-key>
                  <code>{facts.keyFingerprint}</code>
                </dd>
              </div>
              <div>
                <dt>{t.facts.serverLook}</dt>
                <dd data-code-check-look={facts.look}>{t.facts.look[facts.look]}</dd>
              </div>
            </dl>
          ) : (
            <p>{t.facts.noBuild}</p>
          )}
          <p>{t.facts.writtenByServer}</p>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="code-check-outside">
        <OutsideCheckLine />
      </section>

      {t.sections.map((section, i) => (
        <section key={section.title} className="settings-section" aria-labelledby={`code-check-${i + 1}`}>
          <h2 id={`code-check-${i + 1}`} className="settings-heading">
            {section.title}
          </h2>
          <div className="settings-body legal-body">
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
            {section.code && (
              <pre className="code-check-code" tabIndex={0}>
                <code>{section.code}</code>
              </pre>
            )}
          </div>
        </section>
      ))}

      <section className="settings-section" aria-labelledby="code-check-links">
        <h2 id="code-check-links" className="settings-heading">
          {lang === "sv" ? "Länkar" : "Links"}
        </h2>
        <div className="settings-body legal-body">
          <ul>
            {[
              [t.links.key, README_BUILD_KEY_URL],
              [t.links.guide, BUILD_VERIFICATION_URL],
              [t.links.runs, RUNS_URL],
            ].map(([label, href]) => (
              <li key={href}>
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {label}
                  <span className="sr-only"> {tab}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
