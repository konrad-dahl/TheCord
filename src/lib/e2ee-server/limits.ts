import type { RateRule } from "@/lib/limits";

/**
 * Every number the end-to-end encryption routes hold to, and nowhere else. The sizes are of the bytes a browser sends (not of
 * their base64url text) and are checked on the decoded value; a body is also cut by the proxy at 1 MB (src/lib/body-limit.ts),
 * so none of these can be raised past what one request may carry. The design scale is 100 members to a server and 10 to a
 * voice room (D-0417), and a member may hold several devices.
 */

/** Devices one person may have that are not revoked. */
export const MAX_LIVE_DEVICES = 10;
/** A device certificate (the MLS credential), 4 KiB. */
export const CERTIFICATE_MAX_BYTES = 4 * 1024;

/** One key package, 8 KiB. */
export const KEY_PACKAGE_MAX_BYTES = 8 * 1024;
/** A key package reference: the hash the client computes, 16 to 64 bytes (32 for SHA-256). */
export const REF_MIN_BYTES = 16;
export const REF_MAX_BYTES = 64;
/** Key packages in one upload. */
export const KEY_PACKAGES_PER_UPLOAD = 50;
/** Key packages a device may hold that nobody has claimed yet (the last resort one is counted too). */
export const MAX_UNCLAIMED_KEY_PACKAGES = 100;
/** A key package must expire within this long (and not already have), so a package cannot sit for ever. */
export const KEY_PACKAGE_MAX_LIFETIME_MS = 90 * 24 * 60 * 60_000;

/** Groups one person may be in at once (through any device). */
export const MAX_GROUPS_PER_DEVICE = 500;
/** Devices in one group (leaves of the tree): 100 members, a handful of devices each. */
export const MAX_GROUP_DEVICES = 500;
/** Added or removed by one commit. */
export const MAX_ADDS_PER_COMMIT = 100;
export const MAX_REMOVES_PER_COMMIT = 100;
/** One commit, 128 KiB: a commit with a path for 100 members and the proposals it holds. */
export const COMMIT_MAX_BYTES = 128 * 1024;
/** One welcome, 128 KiB: it carries the group's tree for a new device. */
export const WELCOME_MAX_BYTES = 128 * 1024;
/** Welcomes waiting for one device. */
export const MAX_WELCOMES_PER_DEVICE = 200;

/** One encrypted message, 64 KiB. */
export const MESSAGE_MAX_BYTES = 64 * 1024;
/** Messages in one page of a list. */
export const MESSAGE_PAGE_MAX = 100;
export const MESSAGE_PAGE_DEFAULT = 50;
/** Commits in one page of a list. */
export const COMMIT_PAGE_MAX = 100;

/** One blob, 960 KiB: under the 1 MB the proxy takes of a body, so it travels as the raw body of one request. */
export const BLOB_MAX_BYTES = 960 * 1024;
/** What one person may keep in blobs in all, and in how many pieces. */
export const BLOB_QUOTA_BYTES = 256 * 1024 * 1024;
export const BLOB_QUOTA_COUNT = 1000;

/** Devices waiting to be added to one group. */
export const MAX_PENDING_JOINS_PER_GROUP = 100;

/** One key log entry, 4 KiB. */
export const KEY_LOG_ENTRY_MAX_BYTES = 4 * 1024;
/** Entries in one page of a key log. */
export const KEY_LOG_PAGE_MAX = 200;

/** Claims of other people's key packages: a claim uses one up, so a person cannot make them in bulk. */
export const CLAIM_RATE: RateRule = { max: 30, windowMs: 60_000 };
/** Commits one person sends. */
export const COMMIT_RATE: RateRule = { max: 30, windowMs: 60_000 };
/** Devices registered and key packages uploaded. */
export const REGISTER_RATE: RateRule = { max: 30, windowMs: 60 * 60_000 };
/** Other writes (pending joins, key log entries). */
export const WRITE_RATE: RateRule = { max: 60, windowMs: 60_000 };

/** The `prevHash` of a person's first key log entry: 32 zero bytes. */
export const KEY_LOG_START = Buffer.alloc(32);
