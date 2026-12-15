// What the browsers and the proxies in between may keep of an answer from /api. This file imports nothing from the app (no
// "@/" alias), because next.config.ts reads it.

/** The header every answer from /api carries, so no one but the person who asked is ever handed a copy of it later. */
export const API_NO_STORE = "no-store";

/**
 * The /api paths that are left out of it, because they set their own Cache-Control and are meant to be kept by the browser
 * that asked (always private): a file on a message (`/api/attachments/<id>`), a picture (`/api/pictures/<id>`) and the two
 * live streams (`/api/servers/<id>/stream` and `/api/me/stream`, which say `no-cache` and must not be buffered). Everything
 * else under /api, the upload routes' JSON answers included, is no-store.
 */
export const API_KEEPS_OWN_CACHE_CONTROL = ["attachments/", "pictures/", "me/stream(?:/|$)", "servers/[^/]+/stream(?:/|$)"];

/** The `source` of next.config.ts's header rule: /api and everything below it, except the paths above. */
export const API_NO_STORE_SOURCE = `/api/:path((?!${API_KEEPS_OWN_CACHE_CONTROL.join("|")}).*)`;
