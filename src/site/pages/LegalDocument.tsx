import RichText from "@/site/RichText";
import type { Lang, LegalDoc } from "@/i18n/dictionary";

/**
 * A legal text laid out as a document: the title and the day it applies from, a list of the sections beside the text on a wide
 * screen, and the sections one after the other as running text. The text itself is in the dictionary, in both languages.
 */
export default function LegalDocument({ lang, doc }: { lang: Lang; doc: LegalDoc }) {
  return (
    <div className="page doc-page legal">
      <header className="page-header">
        <h1 className="page-title">{doc.title}</h1>
        <p className="legal-applies">{doc.applies}</p>
      </header>

      <div className="doc-layout">
        <nav className="doc-nav" aria-label={doc.title}>
          <ol>
            {doc.sections.map((section, i) => (
              <li key={section.title}>
                <a href={`#legal-${i + 1}`}>{section.title}</a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="doc-main">
          {doc.sections.map((section, i) => (
            <section key={section.title} className="doc-section" aria-labelledby={`legal-${i + 1}`}>
              <h2 id={`legal-${i + 1}`} className="doc-heading">{section.title}</h2>
              <div className="legal-body">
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
      </div>
    </div>
  );
}
