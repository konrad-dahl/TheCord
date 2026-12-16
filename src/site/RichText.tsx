// The small markup the legal texts and a few other sentences use, so a link or an emphasis can sit inside a sentence
// and still be translated with it: **bold**, `code` and [label](name). A name is a page of the site (terms, privacy,
// about, guidelines, report, notice, accessibility) or one of the outside addresses below; the label is the words of the sentence in its own language.
import Link from "next/link";
import type { ReactNode } from "react";
import type { Lang } from "@/i18n/dictionary";
import { pathTo } from "./routes";

export const CONTACT_EMAIL = "contact@konradsystems.se";

const OUTSIDE = {
  mail: `mailto:${CONTACT_EMAIL}`,
  imy: "https://www.imy.se",
  clerk: "https://clerk.com/legal/privacy",
  security: "https://github.com/konrad-dahl/TheCord/security",
} as const;

const PAGES = ["terms", "privacy", "about", "guidelines", "report", "accessibility", "notice"] as const;

/** The names a [label](name) may point to. */
export const LINK_NAMES: string[] = [...PAGES, ...Object.keys(OUTSIDE)];

const TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([a-z]+\))/;
const LINK = /^\[([^\]]+)\]\(([a-z]+)\)$/;

export type Part =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; name: string };

/** Splits a sentence into plain text, emphasis, code and links. */
export function parseInline(text: string): Part[] {
  return text
    .split(TOKEN)
    .filter(Boolean)
    .map((piece): Part => {
      if (piece.startsWith("**")) return { kind: "bold", text: piece.slice(2, -2) };
      if (piece.startsWith("`")) return { kind: "code", text: piece.slice(1, -1) };
      const link = LINK.exec(piece);
      return link ? { kind: "link", text: link[1], name: link[2] } : { kind: "text", text: piece };
    });
}

function isPage(name: string): name is (typeof PAGES)[number] {
  return (PAGES as readonly string[]).includes(name);
}

/** A sentence of the legal texts or the sign-in page, with its links and emphasis in place. */
export default function RichText({ lang, text }: { lang: Lang; text: string }) {
  return (
    <>
      {parseInline(text).map((part, i): ReactNode => {
        if (part.kind === "bold") return <strong key={i}>{part.text}</strong>;
        if (part.kind === "code") return <code key={i}>{part.text}</code>;
        if (part.kind === "text") return part.text;
        if (isPage(part.name)) {
          return (
            <Link key={i} href={pathTo(lang, part.name)}>
              {part.text}
            </Link>
          );
        }
        const href = OUTSIDE[part.name as keyof typeof OUTSIDE];
        if (!href) throw new Error(`Unknown link name "${part.name}" in "${text}"`);
        return (
          <a key={i} href={href} {...(part.name === "mail" ? {} : { target: "_blank", rel: "noopener noreferrer" })}>
            {part.text}
          </a>
        );
      })}
    </>
  );
}
