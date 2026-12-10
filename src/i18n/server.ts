import { cookies } from "next/headers";
import { dictionary, isLang, LANG_COOKIE, translateError, type Dict, type Lang } from "./dictionary";

/** The language of this request: the cookie the switch in the header sets, English when there is none. */
export async function getLang(): Promise<Lang> {
  const value = (await cookies()).get(LANG_COOKIE)?.value;
  return isLang(value) ? value : "en";
}

/** The language and its text for a server component. */
export async function getT(): Promise<{ lang: Lang; t: Dict; err: (message: string) => string }> {
  const lang = await getLang();
  return { lang, t: dictionary[lang], err: (message) => translateError(lang, message) };
}
