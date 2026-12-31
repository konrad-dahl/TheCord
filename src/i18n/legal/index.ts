import type { Lang, LegalDoc } from "../dictionary";
import * as en from "./en";
import * as sv from "./sv";

/** The five legal texts. Both languages hold the same sections. */
export type LegalKey = "privacy" | "terms" | "guidelines" | "report" | "notice";
export const LEGAL_KEYS: readonly LegalKey[] = ["privacy", "terms", "guidelines", "report", "notice"];

export const legalTexts: Record<Lang, Record<LegalKey, LegalDoc>> = { en, sv };

/** The text of a legal page. */
export function legalDoc(lang: Lang, key: LegalKey): LegalDoc {
  return legalTexts[lang][key];
}
