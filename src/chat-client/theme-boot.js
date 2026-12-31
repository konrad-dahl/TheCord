// The chat's shell is one fixed file for everybody, so the person's choice of a light or a dark TheCord is put on <html> here, before
// anything is drawn: a plain script in the head, which the browser runs before the body. Without a choice the stylesheet follows the
// device. scripts/build-chat-client.mjs writes it to a hashed file of its own; the main address does the same on the server (AppShell.tsx).
(function () {
  var found = /(?:^|;\s*)theme=(light|dark)(?:;|$)/.exec(document.cookie);
  if (found) document.documentElement.setAttribute("data-theme", found[1]);
})();
