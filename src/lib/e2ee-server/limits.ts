import type { RateRule } from "@/lib/limits";

/**
 * Every number the end-to-end encryption routes hold to, and nowhere else. The sizes are of the bytes a browser sends (not of
 * their base64url text) and are checked on the decoded value; a body is also cut by the proxy at 1 MB (src/lib/body-limit.ts),
 * so none of these can be raised past what one request may carry. The design scale is 100 members to a server and 10 to a
 * voice room (D-0417), and a member may hold several devices.
 */

/** Devices one person may have that are not revoked. A person who has more from before keeps them and registers no new one. */
export const MAX_LIVE_DEVICES = 5;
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
/**
 * Devices in one group (leaves of the tree). The hybrid suite 0x004F makes every key and path node about 1.2 KB, so a welcome,
 * which carries the whole tree, is about 2.7 KB per device in the group: 250 devices make a welcome of about 670 KB. The proxy cuts
 * a request at 1 MB of base64 (src/lib/body-limit.ts), which is about 700 KB of bytes, and a commit travels with its welcome
 * in one request. Measured 12-16: 499 devices give a welcome of 1.32 MB, which no route can take.
 */
export const MAX_GROUP_DEVICES = 250;
/** Added or removed by one commit. Each added device costs about 2.7 KB of key package in the commit, and a commit with 10 adds
 * and the welcome of a 250-device group stays inside the proxy cut. */
export const MAX_ADDS_PER_COMMIT = 10;
export const MAX_REMOVES_PER_COMMIT = 100;
/** One commit, 680 KiB: a path update for 250 devices measured 304 KB; the largest commit of a batch of adds is measured by e2ee-scale-200. */
export const COMMIT_MAX_BYTES = 680 * 1024;
/** One welcome, 680 KiB: the tree of a group of 250 devices, 667 KB measured. One welcome serves every device the commit adds. */
export const WELCOME_MAX_BYTES = 680 * 1024;
/** Welcomes waiting for one device. */
export const MAX_WELCOMES_PER_DEVICE = 200;

/** One encrypted message, 64 KiB. */
export const MESSAGE_MAX_BYTES = 64 * 1024;
/** Messages in one page of a list. */
export const MESSAGE_PAGE_MAX = 100;
export const MESSAGE_PAGE_DEFAULT = 50;
/** Commits in one page of a list. */
export const COMMIT_PAGE_MAX = 100;
/** The bytes of the commits in one page, 1 MiB: 100 commits of the largest size would be 66 MB. A page holds one commit at least. */
export const COMMIT_PAGE_BYTES = 1024 * 1024;

/**
 * The least time the server keeps an encrypted commit or message, in days. Past it, one that every device has passed is deleted
 * (prune.ts). The privacy text says the number.
 */
export const CIPHERTEXT_FLOOR_DAYS = 30;

/**
 * The bytes one person may store in a day in commits, welcomes, messages and key packages together, 256 MiB. A welcome is stored once for
 * each device it adds, so the dearest thing anybody does in earnest is to let people in: filling a group to its 250 devices, one device
 * to a commit, stored 85 MB when measured, and would store about 125 MB with every welcome at its largest (docs/engineering.md, "Storage
 * limits"). This leaves room to do that twice in one day.
 */
export const STORED_BYTES_PER_DAY = 256 * 1024 * 1024;
/**
 * The same for commits that add nobody (a removal, a renewal of keys), counted by themselves: taking somebody out has to work for a person
 * who has used up the rest. A removal measured 302 KB in the largest group, so this is more than 200 of them.
 */
export const REMOVAL_BYTES_PER_DAY = 64 * 1024 * 1024;
/** The size of the whole database at which commits that add devices, messages and blobs are refused, 5 GiB. The disk is shared with other sites. */
export const MAX_DATABASE_BYTES = 5 * 1024 * 1024 * 1024;
/** How long the size of the database is remembered before it is asked for again. */
export const DATABASE_SIZE_TTL_MS = 60_000;

/** One blob, 960 KiB: under the 1 MB the proxy takes of a body, so it travels as the raw body of one request. */
export const BLOB_MAX_BYTES = 960 * 1024;
/** What one person may keep in blobs in all, and in how many pieces. */
export const BLOB_QUOTA_BYTES = 256 * 1024 * 1024;
export const BLOB_QUOTA_COUNT = 1000;

export { INVITE_PREVIEW_MAX_BYTES } from "./sizes";
export const INVITE_PREVIEW_MIN_BYTES = 28;

/** Devices waiting to be added to one group. */
export const MAX_PENDING_JOINS_PER_GROUP = 100;

/** One key log entry, 4 KiB. */
export const KEY_LOG_ENTRY_MAX_BYTES = 4 * 1024;
/** Entries one person adds to their key log in a day, counted in the database. The log is kept for good; a change of devices is one entry. */
export const KEY_LOG_DAY_RATE: RateRule = { max: 50, windowMs: 24 * 60 * 60_000 };
/** Entries in one page of a key log. */
export const KEY_LOG_PAGE_MAX = 200;

/** Claims of other people's key packages: a claim uses one up, so a person cannot make them in bulk. */
export const CLAIM_RATE: RateRule = { max: 30, windowMs: 60_000 };
/** Commits one person sends. */
export const COMMIT_RATE: RateRule = { max: 30, windowMs: 60_000 };
/** Tries to register a device, and uploads of key packages. */
export const REGISTER_RATE: RateRule = { max: 30, windowMs: 60 * 60_000 };
/** Devices one person registers, so revoking and registering again cannot churn a group. Kept in the process: a restart forgets it. */
export const DEVICE_REGISTRATION_RATE: RateRule = { max: 5, windowMs: 24 * 60 * 60_000 };
/** Cursor reports: one for each group a device has caught up in. */
export const CURSOR_RATE: RateRule = { max: 240, windowMs: 60_000 };
/** Other writes (pending joins, key log entries). */
export const WRITE_RATE: RateRule = { max: 60, windowMs: 60_000 };

/** The `prevHash` of a person's first key log entry: 32 zero bytes. */
export const KEY_LOG_START = Buffer.alloc(32);

// ---- identity recovery and enrolment (audit 2.2.7, 2.2.2) ----

/** The secret-storage blob (the identity seed, sealed) and one passkey's wrap of the recovery key: a few hundred bytes each. */
export const RECOVERY_BLOB_MAX_BYTES = 2 * 1024;
export const RECOVERY_WRAP_MAX_BYTES = 1024;
/** What a client shows to release them: 32 bytes derived from the recovery key or from a passkey's PRF output. */
export const RECOVERY_PROOF_BYTES = 32;
/** Wrong proofs the blob endpoint takes before it locks, and for how long (a proof is 256 bits: this is a guard against a stolen session, not against guessing). */
export const RECOVERY_MAX_WRONG = 10;
export const RECOVERY_LOCK_MS = 24 * 60 * 60_000;
/** Requests to release the blob, wrong or right. */
export const RECOVERY_RATE: RateRule = { max: 30, windowMs: 10 * 60_000 };
/** Writes of the recovery set-up (the blob, a passkey's wrap). */
export const RECOVERY_WRITE_RATE: RateRule = { max: 10, windowMs: 60 * 60_000 };

/** An enrolment request (a device's id, key, an ephemeral key and a nonce) and the approver's answer (the seed and a certificate, sealed). */
export const ENROLMENT_REQUEST_MAX_BYTES = 1024;
export const ENROLMENT_ANSWER_MAX_BYTES = 2048;
export { ENROLMENT_TTL_MS } from "./sizes";
/** Requests one person may have waiting. */
export const MAX_PENDING_ENROLMENTS = 5;
export const ENROLMENT_RATE: RateRule = { max: 20, windowMs: 10 * 60_000 };

// ---- Web Push to a closed browser ----

/** The people one message may name to be alerted (the same cap as the mentions a device counts in a text, `MAX_MENTIONS`). */
export const MAX_NOTIFY = 20;
/** Browsers one person may have subscribed: the oldest goes when a new one comes. */
export const MAX_PUSH_SUBSCRIPTIONS = 10;
/** Subscribe and unsubscribe calls. */
export const PUSH_WRITE_RATE: RateRule = { max: 20, windowMs: 10 * 60_000 };
