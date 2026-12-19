// The worker that shows a Web Push alert while TheCord is closed (docs/architecture.md, "Push is content-free"). Plain JavaScript with no
// imports, served as it is. It has no fetch handler and controls no page: its scope is a folder nothing is served from, and it exists
// so the browser can wake it for a push.
//
// What the server sends is two words, a title and a body, the same for everyone and every message: no sender, no text, no channel name.
// The worker shows exactly those and nothing else, and a click opens the person's direct messages, where the device reads the message.
// Nothing here runs on a timer.
"use strict";

const TAG = "thecord-e2ee";
const MAX_WORDS = 80;

/** The title and the body of the alert from a push's data; the plain words of the app when the data is missing or is not what the server sends. */
function noticeOf(data, language) {
  const fallback = String(language || "").toLowerCase().startsWith("sv")
    ? { title: "TheCord", body: "Du har ett nytt meddelande" }
    : { title: "TheCord", body: "You have a new message" };
  try {
    const parsed = data ? data.json() : null;
    if (parsed && typeof parsed.title === "string" && typeof parsed.body === "string") {
      return { title: parsed.title.slice(0, MAX_WORDS), body: parsed.body.slice(0, MAX_WORDS) };
    }
  } catch {
    // not JSON: the plain words
  }
  return fallback;
}

/** Where a click goes: the direct messages, in the language of the browser. */
function destination(language) {
  return String(language || "").toLowerCase().startsWith("sv") ? "/meddelanden" : "/en/messages";
}

/**
 * The worker's logic with its environment passed in so a test can run it. A push always shows an alert (a browser that gets a push
 * and shows none withdraws the subscription), and one alert replaces the last, so a run of messages is one line.
 */
function createPushWorker({ registration, clients, language }) {
  return {
    onPush(event) {
      const { title, body } = noticeOf(event.data, language);
      return registration.showNotification(title, { body, tag: TAG, renotify: true });
    },
    async onClick(event) {
      event.notification.close();
      const target = destination(language);
      const open = await clients.matchAll({ type: "window", includeUncontrolled: true });
      const here = open.find((client) => "focus" in client);
      if (here) return here.focus();
      return clients.openWindow(target);
    },
  };
}

if (typeof self !== "undefined" && typeof self.registration !== "undefined") {
  const worker = createPushWorker({ registration: self.registration, clients: self.clients, language: self.navigator && self.navigator.language });
  self.addEventListener("push", (event) => {
    event.waitUntil(worker.onPush(event));
  });
  self.addEventListener("notificationclick", (event) => {
    event.waitUntil(worker.onClick(event));
  });
}

if (typeof module !== "undefined") module.exports = { createPushWorker, noticeOf, destination, TAG };
