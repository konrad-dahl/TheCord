export default function Footer() {
  return (
    <footer className="footer">
      <div className="footer-container">
        <div className="footer-bottom">
          <p className="footer-text">
            Built by{" "}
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
            Source on GitHub
          </a>
        </div>
      </div>
    </footer>
  );
}
