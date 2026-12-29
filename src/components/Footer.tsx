"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/I18nProvider";
import { codeCheckText } from "@/i18n/build-check";
import { pathTo } from "@/site/routes";

export default function Footer({ signedIn }: { signedIn: boolean }) {
  const { lang, t } = useI18n();

  return (
    <footer className="footer">
      <div className="footer-container">
        <div className="footer-legal">
          <Link className="footer-link" href={pathTo(lang, "privacy")}>
            {t.footer.privacy}
          </Link>
          <Link className="footer-link" href={pathTo(lang, "terms")}>
            {t.footer.terms}
          </Link>
          <Link className="footer-link" href={pathTo(lang, "guidelines")}>
            {t.footer.guidelines}
          </Link>
          <Link className="footer-link" href={pathTo(lang, "report")}>
            {t.footer.report}
          </Link>
          <Link className="footer-link" href={pathTo(lang, "notice")}>
            {t.footer.notice}
          </Link>
          <Link className="footer-link" href={pathTo(lang, "accessibility")}>
            {t.footer.accessibility}
          </Link>
          <Link className="footer-link" href={pathTo(lang, "codeCheck")}>
            {codeCheckText[lang].footerLink}
          </Link>
          <Link className="footer-link" href={pathTo(lang, "licences")}>
            {t.footer.licences}
          </Link>
        </div>
        <div className="footer-bottom">
          <p className="footer-text">
            {t.footer.builtBy}{" "}
            <a
              className="footer-link"
              href="https://konradsystems.se"
              rel="noopener noreferrer"
            >
              Konrad Dahl
            </a>
          </p>
          <div className="footer-links">
            {signedIn && (
              <Link className="footer-link" href={pathTo(lang, "about")}>
                {t.footer.about}
              </Link>
            )}
            <a
              className="footer-link"
              href="https://github.com/konrad-dahl/TheCord"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t.footer.source}
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
