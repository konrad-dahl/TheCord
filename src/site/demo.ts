import { NextRequest, NextResponse } from "next/server";
import type { Lang } from "../i18n/dictionary";
import { routes } from "./routes";

/**
 * The /demo handler of a language: picks the demo user (`?as=<name>`, the demo_user cookie the demo login reads)
 * and leads to the home page of the same language.
 */
export function demoRedirect(req: NextRequest, lang: Lang) {
  const as = req.nextUrl.searchParams.get("as") || "dev";
  const safe = as.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "dev";
  const res = NextResponse.redirect(new URL(routes[lang].home, req.url));
  res.cookies.set("demo_user", safe, { path: "/", maxAge: 60 * 60 * 24 * 30, sameSite: "lax" });
  return res;
}
