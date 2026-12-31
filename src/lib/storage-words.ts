/**
 * What the server answers when it has no room for what a device sends (src/lib/e2ee-server/storage.ts); the Swedish text of each is in the
 * dictionary's error list. The page knows them too: a message that was refused for one of these is dropped by the device, so the page
 * keeps its text. This file imports nothing, so both sides can read it.
 */
export const STORAGE_FULL = "TheCord is out of storage right now, so nothing new can be saved. Try again later";
export const STORAGE_BUDGET_REACHED = "You have saved as much as one person can in a day. Try again later";

export const isStorageWords = (error: string | undefined): boolean => error === STORAGE_FULL || error === STORAGE_BUDGET_REACHED;
