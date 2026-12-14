let id: string | null = null;

/** This page load's tab id: the stream's address carries it, and the visibility reports refer to it. */
export function currentTabId(): string {
  return (id ??= crypto.randomUUID());
}
