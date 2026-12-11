// The 404 text. The global page (an address that matches no route has no language) shows English first and Swedish
// below; the not-found page inside a language's layout (`only` set) shows that language alone.
import Link from "next/link";
import Icon from "@/components/Icon";
import { dictionary, type Lang } from "../i18n/dictionary";
import { routes } from "./routes";

export default function NotFound({ only }: { only?: Lang }) {
  const langs: Lang[] = only ? [only] : ["en", "sv"];

  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="help" size={24} />
        </span>
        {langs.map((lang, i) => {
          const n = dictionary[lang].notFound;
          const Title = i === 0 ? "h1" : "h2";
          return (
            <section key={lang} lang={lang} className="state-section">
              <Title className="state-title">{n.title}</Title>
              <p className="state-text">{n.text}</p>
              <Link href={routes[lang].home} className="btn">
                {n.back}
              </Link>
            </section>
          );
        })}
      </div>
    </div>
  );
}
