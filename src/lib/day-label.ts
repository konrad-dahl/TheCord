const dayOf = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** Whether two times fall on different days where the reader is. */
export const isNewDay = (before: string | undefined, now: string) => before === undefined || dayOf(new Date(before)) !== dayOf(new Date(now));

/** What a person calls the day: today, yesterday, or its name and date, with the year once it is another one. */
export function dayLabel(iso: string, now: Date, locale: string, words: { today: string; yesterday: string }): string {
  const date = new Date(iso);
  if (dayOf(date) === dayOf(now)) return words.today;
  if (dayOf(date) === dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return words.yesterday;
  const label = date.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }) });
  return label.charAt(0).toUpperCase() + label.slice(1);
}
