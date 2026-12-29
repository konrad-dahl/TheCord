import { dictionary, type Lang } from "@/i18n/dictionary";

/** The files under public/ that hold the licence texts of what is sent to a browser, and the list of all third-party software. */
export const NPM_LICENCES = "/licenses-npm.txt";
export const WASM_LICENCES = "/licenses-wasm.html";
export const FONT_LICENCES = [
  { name: "Schibsted Grotesk", file: "/SchibstedGrotesk-OFL.txt" },
  { name: "JetBrains Mono", file: "/JetBrainsMono-OFL.txt" },
] as const;
const NOTICES = "https://github.com/konrad-dahl/TheCord/blob/main/THIRD_PARTY_NOTICES.md";

/** Where the licence texts are read, in the language of the address. Public: it needs no sign-in. */
export default function LicencesPage({ lang }: { lang: Lang }) {
  const doc = dictionary[lang].licences;
  return (
    <div className="page doc-page legal">
      <header className="page-header">
        <h1 className="page-title">{doc.title}</h1>
      </header>
      <div className="doc-main legal-body">
        <p>{doc.lead}</p>
        {/* The texts are in English, as their authors wrote them */}
        <ul>
          <li>
            <a href={NPM_LICENCES} hrefLang="en">{doc.packages}</a>
          </li>
          <li>
            <a href={WASM_LICENCES} hrefLang="en">{doc.crates}</a>
          </li>
          {FONT_LICENCES.map(({ name, file }) => (
            <li key={file}>
              <a href={file} hrefLang="en">{doc.typeface(name)}</a>
            </li>
          ))}
          <li>
            <a href={NOTICES} hrefLang="en" target="_blank" rel="noopener noreferrer">{doc.notices}</a>
          </li>
        </ul>
      </div>
    </div>
  );
}
