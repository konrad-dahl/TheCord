import RichText from "@/site/RichText";
import type { Lang, LegalDoc } from "@/i18n/dictionary";

/**
 * A legal text laid out like the settings page: a heading on the left and the running text on the right, one section
 * after the other (one column on a phone). The text itself is in the dictionary, in both languages.
 */
export default function LegalDocument({ lang, doc }: { lang: Lang; doc: LegalDoc }) {
  return (
    <div className="page legal">
      <header className="page-header">
        <h1 className="page-title">{doc.title}</h1>
        <p className="legal-applies">{doc.applies}</p>
      </header>

      {doc.sections.map((section, i) => (
        <section key={section.title} className="settings-section" aria-labelledby={`legal-${i + 1}`}>
          <h2 id={`legal-${i + 1}`} className="settings-heading">{section.title}</h2>
          <div className="settings-body legal-body">
            {section.blocks.map((block, j) =>
              Array.isArray(block) ? (
                <ul key={j}>
                  {block.map((item) => (
                    <li key={item}>
                      <RichText lang={lang} text={item} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p key={j}>
                  <RichText lang={lang} text={block} />
                </p>
              ),
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
