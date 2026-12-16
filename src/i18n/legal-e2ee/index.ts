import { dictionary, type Lang, type LegalDoc } from "../dictionary";
import * as en from "./en";
import * as sv from "./sv";

/**
 * Which text a legal page shows. The texts in dictionary.ts describe the service as it runs today (messages stored readably);
 * the ones here describe the encrypted service (D-0417, D-0423) and are shown from the day `E2EE_ENABLED=true`, so no page says
 * the service is encrypted while it is not, and none says it is not once it is. Both languages hold the same sections.
 */
export type LegalKey = "privacy" | "terms" | "guidelines" | "report" | "notice";
export const LEGAL_KEYS: readonly LegalKey[] = ["privacy", "terms", "guidelines", "report", "notice"];

export const encryptedTexts: Record<Lang, Record<LegalKey, LegalDoc>> = { en, sv };

/** The text of a legal page: the encrypted service's when `encrypted` (the server's switch), otherwise today's. */
export function legalDoc(lang: Lang, key: LegalKey, encrypted: boolean): LegalDoc {
  return encrypted ? encryptedTexts[lang][key] : dictionary[lang][key];
}
