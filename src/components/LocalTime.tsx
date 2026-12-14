"use client";

import { useSyncExternalStore } from "react";
import { useI18n } from "@/i18n/I18nProvider";

const subscribe = () => () => {};

/**
 * A moment in the reader's own time zone. A server render does not know that zone, so the HTML (and the first paint of the
 * browser, which must match it) shows UTC and says so; once the page is hydrated the browser's own zone takes its place.
 */
export default function LocalTime({ iso }: { iso: string }) {
  const { t } = useI18n();
  const inBrowser = useSyncExternalStore(subscribe, () => true, () => false);
  const text = new Date(iso).toLocaleString(t.dateLocale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(inBrowser ? {} : { timeZone: "UTC", timeZoneName: "short" }),
  });
  return <time dateTime={iso}>{text}</time>;
}
