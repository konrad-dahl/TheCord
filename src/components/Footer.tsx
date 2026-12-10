"use client";

import { useI18n } from "@/i18n/I18nProvider";

export default function Footer() {
  const { t } = useI18n();

  return (
    <footer className="footer">
      <div className="footer-container">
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
    </footer>
  );
}
