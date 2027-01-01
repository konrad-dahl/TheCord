# Lost keys mean lost history

**Decision (the owner, 2026-12-15, D-0423):** TheCord's end-to-end encryption is complete. The data lives on devices, nobody holds a master key, and if a person loses all their devices and their recovery key their history is gone. Nobody can bring it back, the server's owner included.

## Why

A recovery path that lets the server help (a copy of the key, a reset the operator can approve, a "forgot your key" mail that restores messages) is a path for anyone who can act as the operator, and for a court, an attacker with the operator's access or a bug. To be able to say "not even we can read it", we cannot have that path. This is a product choice: some people will lose history, and the design says so before it happens, not after.

## What exactly is lost, and what is not

| | After losing every device **and** the recovery key | After losing a device but keeping another, or the recovery key |
|---|---|---|
| Message history | Gone. It was stored on the lost devices, sealed, and no copy exists anywhere else | Kept on the devices that remain. With the recovery key and no device left it is gone too: the key restores your identity, not your messages |
| Identity (the key that proves who you are to your contacts) | Gone. You can start over with a new one; every contact is warned that your key changed and has to accept it | Restored with the recovery key: same identity, same safety numbers, no warning to contacts |
| Your place in a server's encrypted group | An owner or a moderator lets your new identity in | If a device of yours is still in it, a new one is added without a press. If none is, an owner or a moderator lets you in again, with the same digits as before. An owner whom nobody else can let in restarts the server's encryption, and that device does not show what was written before |
| The names of a server and its channels | Open again when a device of an owner or a moderator that can open them lets yours in. If nobody has one, the owner gives new names | The same. A device of your own that shows them also sends the key when it opens the server, if you own it |
| Account, memberships, roles | Kept. They belong to your sign-in, not to the keys | Kept |
| Messages others sent you | Others still have theirs; yours cannot be re-sent to you | Kept on the devices that remain |

**A device that was stolen is another matter than one that was lost.** Your identity key is on it, and removing the device does not take the key off. Start over with a new identity then, although you have other devices: open TheCord in another browser, or clear the browser's data for TheCord, and choose to start over. Your contacts are warned, and each server has to let you in again.

A new device starts empty. For direct messages you can ask it to fetch your history from a device of yours that has it, and only you can approve that, on that device.

## How the product makes it plain

- **Setting up refuses to finish until the person confirms it.** When the first device makes the recovery key, the screen (`RecoveryKeySetup`) shows that losing every device loses the history, with or without the key, and that losing the key as well loses the identity. It keeps the button off until the box is ticked. The warning is in `src/i18n/recovery-warning.ts` and the sentence beside the box is `recoveryAck` in `src/i18n/dictionary.ts`, both in both languages.
- **The server enforces the confirmation too.** `POST /api/e2ee/recovery` answers 400 `acknowledgement_required` without it, so nothing about a person's recovery exists on the server for someone who has not confirmed (`src/lib/e2ee-server/recovery.ts`).
- **The recovery key is shown once**, as eleven groups of five characters with a check so a typing mistake is found at once. The server never sees it, only a sealed blob it cannot open and a hash of a value derived from the key.
- **Two ways to unlock**: the recovery key, or a passkey registered with TheCord that supports the PRF extension and wraps the recovery key. A person who keeps a second device signed in has a third way: approving a new device through it.

## What the owner cannot do

The owner cannot read a person's messages, cannot restore them, cannot reset a person's identity without the contacts being warned, and cannot make a device of their own join a group: adding a device needs a commit made by a member's device, a person new to a server is added only when an owner or a moderator approved their identity on their own device, and every reader checks the device's certificate against the person's signed list. What an operator can do to a person's account is remove it from the service, which leaves them with what is on their own devices. Nothing in the server turns that into reading.
