/**
 * Every cookie and browser storage key TheCord sets itself.
 *
 * A non-essential entry (statistics, analytics, advertising, anything the person did not ask for by using a
 * feature) needs a consent step before it is set and a line in the privacy policy's Cookies section
 * (`privacy` in src/i18n/legal) before it may be added here. Today every entry is functional, so
 * TheCord shows no cookie banner.
 *
 * src/__tests__/storage.test.ts scans src/ and the service worker in public/ for every use of document.cookie, localStorage,
 * sessionStorage, indexedDB, caches.open( and cookie-setting calls, and fails when a key is missing from this list. The same test checks
 * that the privacy policy names every entry that is set in production.
 *
 * Cookies and storage that Clerk sets for sign-in are not listed here; the policy names them separately.
 */
export type StorageEntry = {
  /** The cookie name or storage key, exactly as written in the code. */
  key: string;
  where: "cookie" | "localStorage" | "sessionStorage" | "indexedDB" | "cacheStorage";
  purpose: string;
  /** True when the feature cannot work without it, or the person asked for it by using the feature. */
  essential: boolean;
  /** False for entries that only exist in demo mode. Those are left out of the privacy policy. */
  inProduction: boolean;
};

export const storageAllowlist: StorageEntry[] = [
  {
    key: "theme",
    where: "cookie",
    purpose:
      "A light or a dark TheCord, when the person has chosen one in Settings (the word light or dark, 400 days). Set in the browser by ThemeChoice.tsx and removed when the person goes back to the device's own setting. A cookie and not local storage, because the choice is made on the main address and the chat, on an address below it, draws itself by it: AppShell.tsx reads it from the request and the chat's shell from document.cookie, both before anything is drawn. Nothing about it is stored on the account. Essential: the person asks for it by choosing.",
    essential: true,
    inProduction: true,
  },
  {
    key: "muted-servers",
    where: "localStorage",
    purpose: "The old per-browser list of muted servers. Never written any more: it is read once, moved to the person's account and deleted. Muting is kept on the account now.",
    essential: true,
    inProduction: false,
  },
  {
    key: "drafts",
    where: "localStorage",
    purpose:
      "Keeps the text a person was typing in each channel and conversation (one JSON object, at most 50 drafts), so it is still there after a channel switch or a reload; each draft is filed under the signed-in person's id, so another person who signs in on the same browser never sees it; removed when the message is sent, the box is emptied or the person signs out (clearDrafts in draftStore.ts, called by the sign-out buttons and by ClearDraftsWhenSignedOut when Clerk reports nobody signed in). Essential: the person asks for it by typing and it never leaves the browser, so it needs no consent.",
    essential: true,
    inProduction: true,
  },
  {
    key: "sound-settings",
    where: "localStorage",
    purpose:
      "The microphone the person chose for calls (its id in this browser and its name) and the three switches for its sound (src/lib/voice/capture.ts). Written when the person changes one of them in a voice channel, removed when all are back at the start, and sent nowhere. Essential: the person asks for it by choosing.",
    essential: true,
    inProduction: true,
  },
  {
    key: "invite-link",
    where: "sessionStorage",
    purpose:
      "Keeps the secret of an invite link, and the key of its card, while the person signs in from the invite page (src/lib/invite-return.ts), so Clerk is given an address without them. Written on the press on Sign in, removed when the invite page is open again, and gone with the tab otherwise. Essential: the person asked to come back to the invite, and it never leaves the browser.",
    essential: true,
    inProduction: true,
  },
  {
    key: "thecord_2fa",
    where: "cookie",
    purpose:
      "The proof that this Clerk session has shown the second factor: signed, HTTP-only, tied to the Clerk session id, twelve hours from the last use. Essential: the app refuses a session without it, and it is set only after the person has entered a code or used a passkey. Cookies are host-only, so the chat origin has its own copy: /chat-session writes it from the ticket (the same person, the same Clerk session and the `verifiedAt` the main origin's proof held), so the factor is shown once, on the main origin, and the ten-minute rule reads the same time on both.",
    essential: true,
    inProduction: true,
  },
  {
    key: "thecord_chat",
    where: "cookie",
    purpose:
      "The chat origin's own session (src/lib/chat-session.ts): signed, HTTP-only, host-only on the chat origin, naming the person and the Clerk session id they signed in with on the main origin, seven days at most and no longer than that Clerk session, which Clerk's Backend API is asked about. Set only by /chat-session, in exchange for a one-minute, one-use ticket, and only on the chat origin (CHAT_ORIGIN). Essential: the chat origin loads nothing of Clerk's, so this is how it knows who is signed in.",
    essential: true,
    inProduction: true,
  },
  {
    key: "thecord_enter",
    where: "cookie",
    purpose:
      "A random nonce that /chat-start gives a browser on the chat origin (HTTP-only, one hour) and /chat-session removes: the ticket the main origin makes carries its hash and is accepted only from the browser that holds it, so a ticket made for another browser signs nobody in. Set only on the chat origin (CHAT_ORIGIN). Essential: it protects the person's own sign-in and carries nothing else.",
    essential: true,
    inProduction: true,
  },
  {
    key: "tc_browser",
    where: "cookie",
    purpose:
      "A random id the proxy gives a browser the first time it sees it with a signed-in session, and to no other visitor (HttpOnly, SameSite=Lax, 400 days), set for the main host and the chat host together when the chat host is a subdomain of the main host (one id for one browser, so opening the chat from the main site is not read as a new device) and for the one host otherwise, so the security log can tell a sign-in from a browser the account has been used in from one it has not. Only a hash of it is stored. Essential: it protects the person's own account and carries nothing else.",
    essential: true,
    inProduction: true,
  },
  {
    key: "thecord-e2ee",
    where: "indexedDB",
    purpose:
      "The end-to-end encryption package's database (src/lib/e2ee): the device's keys and groups, sealed with a key the browser holds and cannot show, so a conversation can be read again after a reload. Created on the chat origin once the person opens the chat (E2EE_ENABLED is on in production); an instance with the switch off never opens it. Essential: the person asks for private conversations by using them. The privacy policy's Cookies section names it.",
    essential: true,
    inProduction: true,
  },
  {
    key: "thecord-build-pin",
    where: "cacheStorage",
    purpose:
      "The chat origin's build pin (public/chat-sw.js, the Cache API): the signed list of the hash of every file of the build the person was first given, its signature and the key that checks it, and a newer signed list while it waits for the person to accept it, so a changed file is noticed before it runs. Created only by the service worker the chat origin registers, which exists when the encryption switch and the chat origin are on (E2EE_ENABLED, CHAT_ORIGIN; both are on in production); an instance with them off never opens it. Stays in the browser and is sent nowhere. Essential: it is the check that protects the person's keys. The privacy policy's Cookies section names it.",
    essential: true,
    inProduction: true,
  },
  {
    key: "thecord-build-files",
    where: "cacheStorage",
    purpose:
      "The chat origin's build files (public/chat-sw.js, the Cache API): the files of the build that passed the check against the pinned list. Created only by the same service worker, which runs in production because the encryption switch and the chat origin are on; an instance with them off never opens it. Stays in the browser and is sent nowhere. Essential: the person asks for private conversations by using them. The privacy policy's Cookies section names it.",
    essential: true,
    inProduction: true,
  },
  {
    key: "demo_user",
    where: "cookie",
    purpose: "Picks the demo user in demo mode. Never set in production.",
    essential: true,
    inProduction: false,
  },
];
