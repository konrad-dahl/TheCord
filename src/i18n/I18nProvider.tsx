"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { dictionary, translateError, type Dict, type Lang } from "./dictionary";

interface I18n {
  lang: Lang;
  t: Dict;
  /** An answer from the server or a validation schema, in the chosen language when it is a known one. */
  err: (message: string) => string;
}

const I18nContext = createContext<I18n | undefined>(undefined);

/** The root layout reads the language from the cookie on the server and hands it down, so the first paint is already right. */
export function I18nProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  const value = useMemo<I18n>(
    () => ({ lang, t: dictionary[lang], err: (message) => translateError(lang, message) }),
    [lang],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const context = useContext(I18nContext);
  if (!context) throw new Error("useI18n must be used inside I18nProvider");
  return context;
}
