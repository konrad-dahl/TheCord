import Link from "next/link";
import Icon from "@/components/Icon";
import { getT } from "@/i18n/server";

export default async function NotFound() {
  const { t } = await getT();

  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="help" size={24} />
        </span>
        <h1 className="state-title">{t.notFound.title}</h1>
        <p className="state-text">{t.notFound.text}</p>
        <Link href="/" className="btn">
          {t.notFound.back}
        </Link>
      </div>
    </div>
  );
}
