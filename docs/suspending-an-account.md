# Suspending an account

For whoever runs the site. The [terms](https://thecord.konradsystems.se/en/terms) say that an account that breaks them can be suspended; this is how it is done and lifted. How the app enforces it is in [the architecture](architecture.md#suspended-accounts).

## What it does

From their next request the person can use nothing in TheCord, on any device, on the site or in the chat. What they had open, a call included, ends within half a minute. When they sign in they read that the account is suspended, since when, until when, the reason as you wrote it, and that they can object by mail to contact@konradsystems.se. They can still download their data and delete it.

Nothing in the account changes: memberships, servers, messages and devices are there when the suspension ends. A server they own goes on for the others.

## Before you start

- **The user id.** It is the `id` of the row in `User`, a UUID, and not the id at Clerk. A report holds it as `targetUserId`, and the suspended person reads it on their screen and is asked to give it when they object.
- **The reason.** The person reads it, word for word, so write it to them, in a language they read: what was done and which rule it broke. At most 500 characters. It is kept after the account is gone, so name nobody in it, and put no address in it (the script refuses one). The database's log holds it as well, for as long as that log is kept.
- **The database account.** `DATABASE_URL` is the one that owns the tables, the same as for the migrations, whose statements the database logs. The script refuses the app's own.

## The commands

The image built from the `migrate` target of `Dockerfile.deploy` holds the script and everything it needs. With the owner's `DATABASE_URL` in the environment, on the database's network:

```bash
docker run --rm --network <network> -e DATABASE_URL <migrate image> \
  node scripts/suspend-account.mjs suspend <user id> --reason "You sent spam to 14 people, which the guidelines do not allow." --days 7
```

Without `--days` it lasts until it is lifted. Running `suspend` again on an account that is suspended gives it the new reason and the new end, counted from now.

```bash
docker run --rm --network <network> -e DATABASE_URL <migrate image> \
  node scripts/suspend-account.mjs lift <user id>
```

A suspension with an end needs no lift: it is over when the time has passed. The script says what it did, and exits with 1 and one line when it did nothing: an id that no account has, an empty reason, a lift of an account that is not suspended. It never reads or prints an address.

## What is kept

Every suspension and every lift is a row in [`SuspensionEntry`](data-model.md#suspensionentry), written in the same transaction as the change, and a line in the person's own security log. The person gets the entries in their data export. No mail is sent.

```sql
SELECT "action", "reason", "until", "createdAt" FROM "SuspensionEntry" WHERE "userId" = '<user id>' ORDER BY "createdAt";
```

## When the person deletes the account

They can, and the suspension goes on. The deletion keeps a keyed hash of their Clerk user id, the id the account had, the dates and the reason in [`SuspensionAfterDeletion`](data-model.md#suspensionafterdeletion). When they sign in again they read the same screen, and no account is made. The row goes when the suspension ends; one that had no end is kept for 12 months after the deletion.

To lift it, run the same `lift` with the id the account had. The person reads that id on their screen. Without it, the rows that still run are listed by:

```sql
SELECT "id", "suspendedAt", "suspendedUntil", "suspensionReason" FROM "SuspensionAfterDeletion" ORDER BY "suspendedAt";
```

A new reason or end cannot be given to an account that is deleted.

## What it does not do

It does not reach the sign-in at Clerk, which other sites share, and it knows the person by their Clerk user only. Somebody who also deletes their Clerk user and makes a new one, with the same address or another, gets in with a new account that is not suspended.
