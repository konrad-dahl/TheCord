import Link from "next/link";
import Icon from "@/components/Icon";

export default function NotFound() {
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="help" size={24} />
        </span>
        <h1 className="state-title">Page not found</h1>
        <p className="state-text">The address is wrong, or the page was removed.</p>
        <Link href="/" className="btn">
          Back to the start
        </Link>
      </div>
    </div>
  );
}
