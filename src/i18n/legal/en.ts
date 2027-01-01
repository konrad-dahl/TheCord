import type { LegalDoc } from "../dictionary";

/**
 * The English legal texts, shown on the legal pages. The Swedish texts (./sv.ts) hold the same sections, blocks and list
 * lengths. A block is a paragraph (a string) or a bulleted list (an array of strings); see LegalDoc.
 */
export const APPLIES = "Applies from 2026-12-29";
/** The privacy policy has a date of its own: a change to it alone asks nobody to accept again. */
export const PRIVACY_APPLIES = "Applies from 2027-01-01";

/** Beside every invitation to send us something: holding or viewing such a picture is itself a crime. */
const CHILD_ABUSE_WARNING = "Never send us a picture, video or file that shows sexual abuse of a child, not even as a screenshot for proof. Tell us where it is. You can also tip off the police (114 14) or ECPAT's hotline (ecpat.se/hotline).";

export const privacy: LegalDoc = {
  title: "Privacy policy",
  description: "What TheCord stores about you, what the encrypted service still lets the server see, why, for how long, and how to export or delete it.",
  applies: PRIVACY_APPLIES,
  sections: [
    {
      title: "In short",
      blocks: [
        [
          "TheCord is end-to-end encrypted. Messages and files are encrypted on your device, and only the people in a conversation can read them. Konrad Dahl cannot, and nor can anyone who gets hold of the server or its backups. The page that holds the keys is delivered by our server each time; see The limit of a web client under What encryption protects, and what it does not.",
          "The keys are on your devices. If you lose every device, your history is gone and we cannot bring it back, even if you still have your recovery key.",
          "The server still sees who is in which conversation, when something is sent and about how large it is, your name and picture, and the descriptions and topics of servers and channels. It can read the names of a server and its channels only until the owner's device has encrypted them. It does not see what you write.",
          "Your sign-in goes through Clerk (USA), and the domain's name records are held by Cloudflare (USA). Security emails are sent by Brevo (France). The server is in Germany.",
          "You can download your data and delete your account under Settings. You can complain to the Swedish Authority for Privacy Protection (IMY) at [imy.se](imy).",
        ],
        "**Your right to object.** Where we process your data because it is in our legitimate interest, you can object at any time. We then stop, unless we can show a compelling reason that weighs more than your interest (article 21 of the GDPR). Write to [contact@konradsystems.se](mail). The details are under Why we process the data and Your rights.",
        "The rest of this page says the same in detail.",
      ],
    },
    {
      title: "Controller and contact",
      blocks: [
        "TheCord is a small social platform for closed groups. Konrad Dahl runs it as a private person, and he is the controller of the data in the service.",
        "The one address for everything is [contact@konradsystems.se](mail): questions about personal data, requests to have your data corrected, handed over or deleted, notices of illegal content (see [Notice and action](notice)) and questions from authorities. We write back in Swedish or English.",
      ],
    },
    {
      title: "What we store",
      blocks: [
        [
          "**Account:** your email address and your name, which we copy from Clerk when your account is created, at the first thing you save: starting to set up your second step (if there is no name we use the part of the address before the @), your Clerk id and the time the account was created.",
          "**Second step:** if you turn on an authenticator app, its secret (stored encrypted) and your backup codes (stored only as one-way hashes, so we cannot read them). For each passkey you register: the name you gave it, its credential id and public key, a use counter, how it connects, whether it can be backed up and whether it offers the PRF feature, with the times it was added and last used. We keep no phone number: TheCord sends no text messages.",
          "**Acceptance of the terms:** the version of the terms you accepted and the time you accepted it. We keep it as proof that you accepted them, and we ask you to accept again when the terms change.",
          "**Servers and channels:** the server's name, its description and icon if it has them, its invite code, whether guests may post and when it was created; for each channel its name, its place in the list, its topic if it has one, whether it is private and, for a private channel, who may read it. The names reach us readable when a server is made. When the owner then opens the server, their device encrypts them, and from then on we hold the names, also of channels made later, only encrypted. The rest is not encrypted: the server needs it to work.",
          "**Memberships:** which servers you belong to, your role in each (owner, moderator or guest) and when you joined.",
          "**Invites and join requests:** an invite link has a secret code, the server it opens, who made it, when it runs out, how many times it may be used and has been used, and whether it was withdrawn. The name of the server on the card of an invite is sealed on the device of whoever made the link, under a key that stays in the part of the address after the # and never reaches us. Every new member of a server is approved by its owner or moderators, so when you join with a link your request to join is stored with the server, your account and the time. An approved request is deleted when the member is added. A refused request is kept, with who refused it and when, and still shows to you as waiting, so that the same request cannot be made again.",
          "**Sign-in methods:** a copy of whether your account has a second step and backup codes, and the ids of your passkeys, as Clerk reported them at your last sign-in. We keep it so that we can see when one is added or removed and tell you.",
          "**Messages, replies, edits, reactions and files, as ciphertext:** for each one the server holds an encrypted blob of bytes, the group it belongs to, its number in the group, the time it arrived and its size (padded to a fixed step, so the size says little). It does not hold the text, the kind (a message, an edit, a deletion, a reaction), the name or the type of a file, or any key. A file is stored encrypted and padded to one of a few standard sizes, and with it we keep the account that uploaded it, the conversation or channel it was put in, when it was uploaded and when the message with it was sent. Which account sent a message is known to the server while the request is being made, and is not stored with the message. When you mention somebody in a channel, or reply to them, your device also tells the server who it is, so that they can be notified; the server uses that while it receives the message and does not store it. It does not learn what you wrote, or whether it was a mention or a reply. The web server's log keeps, for at most 24 hours, the time, the address with its last part cut off and the page of each request, so for that time it can show that a request came from a network when a message arrived.",
          "**Devices and keys:** for each of your devices, its id, its certificate (your identity's public key and a signature over the device's public key; your identity is your own set of keys, which is how the people you talk to know it is you), the one-time public keys it has published so that others can add it to a conversation, the commits and welcome messages that add and remove devices (encrypted to the devices they concern), and a signed log of the changes to your list of devices. These are public keys and signatures: no private key leaves your device. For each device and each conversation it is in, we also store how far it has fetched (the number of the last message and of the last change to the group), so that we know what can be deleted. A new device's request to join is kept for ten minutes.",
          "**Recovery:** the recovery blob, which is your identity key sealed in your browser under the recovery key (we never hold that key, so the blob cannot be opened here), a hash of a proof that releases it, the time you confirmed the warning about lost devices and keys, the number of wrong tries and the time a lock ends.",
          "**Pictures:** a profile picture if you set one, and a server icon, a server description and a channel topic if you own a server. The picture is stored on the server's disk under a random name; in the database we keep that name, the type found from the file's contents (PNG, JPEG, GIF or WebP, up to 2 MB), and its size. A description (up to 240 characters) and a topic (up to 120) are plain text stored with the server and the channel.",
          "**Read markers and presence:** how far you have read in a channel or a conversation is kept on your devices and sent between them as an encrypted message. The server sees only that one arrived. Whether you are online, idle or typing is kept in the memory of the running server while you are connected and is never written to the database or the backups.",
          "**Voice:** which voice room you are in, and whether you have muted yourself or turned the sound off, for as long as you are in it. The sound itself is end-to-end encrypted and is not stored.",
          "**Moderation:** when an owner or a moderator bans or times out a member, removes a member, or the owner changes a member's role, hands the server to another member, makes a new invite code or restarts a broken encrypted group, the server writes one entry in its moderation log: what was done, who did it, who it was about, the reason they gave and the time (and, for a time-out, how long it lasts, and for a change of role, the role). A ban also keeps the role the person had, so it can be lifted under the same rules, and a time-out keeps the time it ends. The log holds no message text.",
          "**Suspension:** if we suspend your account, the time it began, when it ends if it has an end, and the reason, which you read when you sign in. Each time we suspend an account or lift a suspension we also write one entry with what was done, the reason, the end and the time. If you delete your account while it is suspended, we keep a code made from your Clerk id with a secret key, together with the account's number, the dates and the reason.",
          "**Blocks:** when you block someone we store the two accounts and the time.",
          "**Reports:** the app has no button yet that sends us a signed copy of an encrypted message. If one reaches us, we check its signature and keep that evidence for 90 days. We keep, for as long as the report exists, who reported, who was reported, the server it concerns if any, for a report of a message the group and its number in the group, the reason you picked from the list, your own line if you wrote one (up to 300 characters), the time, who handled it and when, and a commitment: a hash of the signed message and the head of the key log, which says nothing of the message but lets anyone who still holds it show that it is the one reported. A report of a person holds no message. We keep no other copy of the text of an encrypted message.",
          "**Notification settings:** for each server and channel where you have chosen to hear everything, only mentions or nothing, that choice.",
          "If you turn on notifications to a closed browser, we keep your browser's push address, its two keys and your language until you turn them off or delete your account. When a message arrives we send an encrypted signal with no sender and no text through your browser maker's push service (for example Google, Mozilla, Apple or Microsoft), which sees that a signal went to your browser and when, and may process that outside the EU.",
          "**Limits:** so that nobody can flood the service, we count how many times you have opened a conversation, set a profile picture, exported your data and used an invite to join a server within the current window (an hour, ten minutes for joining). For each kind there is one row with your account, the time the window opened and the number of times. How fast you send messages, react, search and open live connections is counted in the memory of the running server and is not stored. So that nobody can fill the disk, we also count how much encrypted data you have stored in each of the last 24 hours, as a number of bytes, and how many times your list of devices and keys has changed in a day. A row says how much you stored in an hour, and neither what nor in which conversation.",
        ],
        "TheCord stores no password. If you sign in with an email address and a password, Clerk keeps the password for us (see Clerk and shared responsibility). The app and its database hold no location data and no readable IP addresses. So that nobody could flood the newsletter sign-up while it took addresses, we counted the sign-ups of each caller under a hash of the caller's network address, made with a secret key. We treat that hash as personal data, and it is removed once a day has passed since its hour ended; the clean-up runs when someone next does one of the things we count under Limits, so on a quiet day it can take longer. The security log keeps a one-way hash of each browser's own id. The web server's log and the voice server do see addresses, as described under Hosting and logs and Voice and LiveKit. What the server can still see of how you use TheCord is listed under What the server still sees.",
      ],
    },
    {
      title: "Why we process the data",
      blocks: [
        "We process the data to give you the service: an account, servers to create and join, roles and chat between members, with a mark on what is new to you. The legal basis is contract under article 6.1(b) of the GDPR, because the processing is needed to carry out the [terms](terms) between you and us. That covers your account, the second step you turn on, servers, memberships, messages, direct messages, files, pictures, replies, reactions, blocks, read markers, notification settings and your request to join a server, your devices and keys, your recovery blob, presence and typing, invite links and the history your own devices send each other.",
        "Some processing rests on legitimate interest under article 6.1(f). In each case we have weighed our interest against yours, and you can ask us for the weighing by writing to [contact@konradsystems.se](mail). The interests are:",
        [
          "**Keeping the service safe:** the web server log, the security log and the email about a new device, the limit counters and, for the newsletter sign-up, the hash of the caller's network address, the hash of your browser's id, the database log and Clerk's protection against abuse. Our interest is to detect and investigate abuse and break-ins, to stop anyone flooding the service and to warn you when something unusual happens to your account.",
          "**Being able to restore the service after a fault:** the backups.",
          "**Being able to show that you accepted the terms:** the record of which version you accepted and when.",
          "**Keeping order in a server:** bans, time-outs, the moderation log and the record of a refused request to join. The interest is that the owners and moderators of a server can keep order in it, show afterwards what was done and why, and keep a person who was refused from asking again and again.",
          "**Keeping order in the service:** the suspension of an account and our entries about it. The interest is that we can stop somebody who breaks the terms, and show afterwards what we did and why. We keep the code from a deleted account so that nobody gets round a suspension by deleting the account and signing in again.",
          "**Looking after reports:** a report is read to decide whether a message or a person breaks the guidelines or the law. The evidence that comes with a report (the signed message and the key log, kept for 90 days) and its commitment rest on the same interest: being able to act on a report and to show afterwards what was reported and what was done. Our interest, and that of the people who use the server, is a place that is safe to be in. Where the law obliges us to act on a notice of illegal content (the act on responsibility for electronic bulletin boards), or an authority has a legal basis to order us to hand something over, the basis is legal obligation under article 6.1(c), and what we can hand over is what this policy says we hold.",
        ],
        "Accepting the terms forms the agreement between you and us. The one thing that rests on consent (article 6.1(a)) is the addresses given in the newsletter sign-up before TheCord opened, described under The newsletter sign-up.",
        "**What you have to give.** Giving us the data for an account is a condition of the contract between us, and no law requires it. To create an account we need your email address, which Clerk checks when you sign in; without it there is no account and we cannot give you the service. If you have given a name at Clerk we use it, and if not we use the part of the address before the @. Everything else comes from what you choose to do in the service, such as a profile picture, a second step, a server or a message. The newsletter sign-up was voluntary, and you can use TheCord without having been in it.",
        "We make no decisions about you by automatic means that have legal effects on you or affect you in a similarly significant way. We do not build a profile of you for advertising or for any purpose of our own. Clerk's protection against abuse makes its own checks on your browser, described under Clerk and shared responsibility and Cookies and browser storage.",
      ],
    },
    {
      title: "Who sees what",
      blocks: [
        [
          "**Members of a conversation** read its messages on their own devices, with the sender's name and the time. Whoever joins a server later reads nothing that was sent before they joined: the earlier messages were encrypted for the people who were there. The owners and the moderators of a server approve who joins.",
          "**Roles** decide what members may do: owners and moderators can remove, ban and time out members according to their role, and the owner can change roles and delete the server. They have no way to read a message that is not theirs: no role holds a hidden key. The full list is under [About TheCord](about).",
          "**Moderation:** a person who is banned or timed out is told so, with the reason, and a time-out also with the time it ends. The moderation log, with who did what to whom and why, can be read by the owner and the moderators of that server in its settings, and by nobody else. The same page lists the people who are banned from the server, with the reason.",
          "**Direct messages** are readable by the two people in the conversation, on their devices, and by nobody else: not by us, not by the owners and moderators of the servers you share. You can start a conversation with a member of a server you share, and you can send new messages only while you still share at least one server with the other person and neither has blocked the other.",
          "**Files** are encrypted before they leave your device, and the key to open one is inside the message that names it. Only the people who can read the message can open the file. A profile picture, a server icon, a server description and a channel topic are not encrypted: a profile picture can be opened by people who are signed in and share a server or a conversation with you, an icon by the members of the server, a description and a topic by the members.",
          "**Presence and typing:** while you are connected, the members of your servers see whether you are online, idle or offline, and when you are typing in a channel. None of it is stored.",
          "**Your email address** is shown to no other user, neither in the interface nor in the data the server sends to members' browsers. Other members see your name. If you have no name, they see the part of the address before the @.",
          "**Blocks:** a block is seen by you alone, in Settings. The person you blocked is not told, and cannot see it.",
          "**Reports:** a report of a message in a server, or of a member of it, is read by the owner and the moderators of that server, who see who reported it, the reason, your line and, where one has reached us, the message as its author signed it, with any key to a file attached to it. A report about the owner of a server is read by its moderators, if it has any, and by the person who runs TheCord, who sees what the report itself holds and gets no way into the server. A report of a direct message, or of a person you met only in a conversation, is read only by the person who runs TheCord, since only the two people in a conversation can read it. When a report waits for the person who runs TheCord, they get an email that says so, with no names and nothing from the report in it. The person who is reported is not shown a report about them as a matter of course and is not told who made it. Nobody besides those who read the report is told your name. A report discloses the message you report, and only that message, to those who read it: the rest of the conversation stays unreadable to us.",
        ],
        "We do not sell the data and do not use it for advertising.",
        "We hold no key to your messages. If an authority with a legal basis asks, we hand over only what we hold, which this policy lists, and we cannot decrypt it.",
      ],
    },
    {
      title: "What encryption protects, and what it does not",
      blocks: [
        "TheCord is end-to-end encrypted. Text messages, replies, edits, reactions, deletions, files and the sound of calls are encrypted on your device before they leave it, with keys from MLS (RFC 9420, in a library that runs in your browser). The keys live on the devices of the people in a conversation. We hold no master key, and nobody, Konrad Dahl included, can read a message, open a file or listen to a call from the server or its backups. A call has the keys of the whole server it is held in, not of the people in the call alone (see Voice and LiveKit).",
        [
          "**Lost devices, lost history.** If you lose every device, your message history is gone and we cannot bring it back, even if you still have your recovery key. The key restores your identity, so the people you talk to keep trusting you; it does not restore messages. You confirm that when you set up your first device.",
          "**No earlier history for new members.** A person who joins sees only what is sent from then on. A device you add later also starts empty; for direct messages you can ask it to fetch your history from a device of yours that has it, and only you can approve that, on that device.",
          "**No hidden access.** Owners, moderators and we have no extra way to read. They act on what people report to them.",
          "**The old readable messages are deleted.** Messages and files sent before encryption was switched on were stored so that we could read them. All of them were deleted from the service by 25 December 2026, and nothing new is stored that way. Backups made before that still hold them until the last one runs out on 8 January 2027, and the disk can keep traces in its free space until that space is used again.",
          "**Scale.** TheCord is designed for up to 100 members in a server and 10 people in a voice room.",
        ],
        "**The limit of a web client.** The code that encrypts is delivered to your browser by our server each time you open the page, so a server that wanted to could send you changed code that gives away your keys. We make that hard and easy to detect: the chat runs on its own address (chat.thecord.konradsystems.se) that loads no third-party script, under a strict content policy; each build publishes a signed list of the hash of every file; a service worker pins the build you have; and anyone can rebuild a build from the public source and compare. This catches a change for people who check, and does not prevent it for people who do not: you are still trusting the page you are served, in a way you would not be trusting a program you installed and checked yourself.",
        "End-to-end encryption does not hide who talks to whom and when. That is the next section.",
      ],
    },
    {
      title: "What the server still sees",
      blocks: [
        "These are the things the server can see or keeps, and that we, as the people who run it, can reach. They say that you use TheCord and with whom, and not what you say.",
        [
          "**Membership:** which accounts are in which servers and conversations, with their roles, and when they joined.",
          "**Names and pictures:** your name, the names of a server and its channels until the owner's device has encrypted them, server descriptions, channel topics, which channels are private and who may read them, profile pictures and server icons. They are not encrypted.",
          "**Your email address:** it is encrypted in the database, so a copy of the database does not show it. The key is on the server, which has to be able to write to you and to show you your own address. That is why we can reach it.",
          "**Presence and typing:** whether you are online, idle or typing, while you are connected. Only in memory.",
          "**Read markers:** that one of your devices told the others that you had read something, and when. Where it was and how far you read is encrypted.",
          "**Timing and size:** that an encrypted message or file of some size arrived in some group at some time, that your devices fetched it, and how far each of them has come. The request comes from your signed-in account, so the server sees who sends at the moment it happens, even though it does not keep the sender with the message. For a file it keeps the account that uploaded it.",
          "**Calls:** who is in which voice room and when, who has muted themselves or turned the sound off, and the size and timing of the packets that carry the sound. Not what is said.",
          "**Devices and key changes:** how many devices you have, when you add or remove one, and when your key log changes.",
          "**Reports:** what a report holds, as described under What we store.",
          "**IP addresses:** the web server's log sees them, and so does the voice server for a call.",
          "**Database log:** each statement sent through the operator's database accounts is written to a log, with the account and the program that sent it. It is there so that a person who reads the database by hand leaves a trace. A value typed by hand into a statement is written as typed. The app has an account of its own, and what it does for you while you use the service is not written there, apart from a statement the database answers with an error, which is written without its values. The log is deleted automatically: every day, log files older than 31 days are removed.",
        ],
        "A database dump or a backup holds this and ciphertext, and no message text, no file and no key to either.",
      ],
    },
    {
      title: "How long we keep the data",
      blocks: [
        "What you put into the service stays until it is deleted, with no fixed deletion period. The exception is the encrypted messages on our server, which we delete as said below:",
        [
          "**Account:** until you delete it under Settings.",
          "**Second step:** until you turn the authenticator app off or remove the passkey, or delete the account. A used backup code stays as a used hash until you make new codes or turn the app off.",
          "**Acceptance of the terms:** as long as the account exists.",
          "**Membership:** until you are removed from the server, leave it or delete the account.",
          "**Join requests:** an approved request is deleted when the member is added. A waiting or refused request stays until the server or your account is deleted.",
          "**Invite links:** until the server is deleted. If you delete your account, the link that shows who made an invite is removed.",
          "**Sign-in methods:** until you delete the account.",
          "**Read markers:** a read marker is a message in the group of your own devices, and its ciphertext is deleted like that of any message, and at the latest when the account is deleted.",
          "**Presence and typing:** not stored. They exist while you are connected, and a few seconds after you close the last tab nothing is left.",
          "**Messages, replies, edits and reactions:** we delete the ciphertext of each from our server once every device in the conversation has fetched it and it is at least 30 days old; a job does this once a day. The same goes for the changes that add and remove devices. A device that has not been opened holds back what was sent after it joined, until it is opened or removed. It all goes at once, whatever its age, when a conversation is deleted (a direct conversation: when both accounts are gone), a private channel is deleted or a server is deleted. The public channels of a server share one group, and we cannot tell them apart in it, so deleting a public channel does not delete the ciphertext of its messages: it goes by the 30-day rule. An edit and a deletion are themselves encrypted messages, which the server cannot tell from any other, so deleting a message does not remove its ciphertext at once; the devices of the people in the conversation stop showing it. **Files** are stored apart from the messages: a file's ciphertext is removed when its message is deleted, when its conversation, channel or server is deleted and when the account that stored it is deleted. A file that was uploaded and never sent is removed at the first upload anyone makes once it is a day old. On a device a message stays until it is deleted, the device is removed or the browser's data is cleared. A copy someone has already made by a screenshot is theirs. A copy sent to us in a report is kept as described under Reports.",
          "**Direct messages:** the same, with the conversation. If you delete your account, the encrypted messages you sent stay in the other person's conversation, readable on their devices only, and show as Deleted user. A conversation is deleted, with all the ciphertext we hold of it, when both people's accounts are gone.",
          "**Devices and keys:** a device's certificate and key packages until you remove the device or delete the account (a one-time key package is handed out once, and expires at the latest 90 days after it was published); your signed key log until you delete the account.",
          "**Recovery:** until you replace the recovery key or delete the account.",
          "**Pictures:** until you change or remove them, and when you delete your account (your profile picture) or the server is deleted (its icon). Replacing a picture removes the old file at once.",
          "**Bans and time-outs:** a ban stays until an owner or a moderator lifts it, the server is deleted or you delete your account. A time-out stops having any effect at the time it ends, at most a week after it was given, and its record stays until a new time-out replaces it or the server or your account is deleted.",
          "**Moderation log:** as long as the server exists. If you delete your account, the entries that name you stay in the log without any link to you and show as Deleted user.",
          "**Suspension:** the suspension is on your account until we lift it or a new one replaces it. One with an end has no effect after it. If you delete the account while it is suspended, the code, the number, the dates and the reason are kept until the suspension ends or we lift it, or for 12 months if it has no end, and are then deleted within a day. Our entries about suspensions are kept for as long as TheCord exists. If you delete your account they stay without any link to you.",
          "**Blocks:** until you take the block back or either of you deletes the account.",
          "**Reports:** the evidence that came with a report (the signed message and the key log) is deleted 90 days after the report was made, whether or not it has been handled. The report itself, with the reason, your line, who was reported, who handled it, the group and number of the reported message and the commitment, stays as long as the server exists, and a report outside any server until the person who runs TheCord has handled it and removes it. If you delete your account, the reports you made stay without any link to you and show as Deleted user, and the reports about you stay without any link to you. A report is part of how a server and the site look after their members. If you ask us to delete a report about you, we assess it on its own and give you our reason if we keep it, for example that it is needed to deal with an open matter or to defend a legal claim.",
          "**Servers:** until the owner deletes them, or deletes their account while nobody else is a member.",
          "**Notification settings:** until you change them, you are removed from the server, the channel is deleted or you delete the account.",
          "**Limit counters:** a row is removed once its window ended more than a day ago (the clean-up runs when someone next does one of the things we count this way, so on a quiet day it can take longer), and with your account. The counters of the newsletter sign-up, which belong to no account and are kept under a hash of a network address, are removed by the same day rule and the same clean-up.",
          "**Newsletter sign-up:** until the announcement that TheCord has opened has been sent plus 12 months, until you delete your data under Settings with the same address, or until you ask us to delete it at [contact@konradsystems.se](mail).",
          "**Security log:** 12 months, then each event is deleted; all of it goes with the account.",
          "**Server log:** at most 24 hours.",
          "**Database log:** log files older than 31 days are deleted every day.",
          "**Backups:** what you delete is gone from all copies within 14 days. Each nightly copy is kept 7 days, and Hetzner's daily image of the whole server, which holds those copies too, is kept 7 days.",
        ],
        "If an authority with a legal basis orders us to keep something, we keep it as long as the order says, even past the times above.",
      ],
    },
    {
      title: "The newsletter sign-up",
      blocks: [
        "While TheCord was in development, account creation was restricted, and the start page offered a sign-up to hear when it opens. TheCord is open now, and the sign-up takes no new addresses. This section is about the ones given before. Nobody needed an account for it, and the form sets no cookie and sends no email.",
        [
          "**What it stores:** your email address (in lower case), the language of the page you used (Swedish or English) and the time you signed up, and the version of the consent line you ticked. Nothing else: no name, no IP address and no device information goes into it, and it is linked to no account.",
          "**Why:** so that we can write to you once, when TheCord opens, to tell you that it has. The legal basis is your consent, article 6.1(a) of the GDPR. You give it by ticking the box beside the form, and you can take it back at any time by writing to [contact@konradsystems.se](mail); withdrawing does not affect what was done before.",
          "**How long:** until the announcement that TheCord has opened has been sent, plus 12 months, or until you ask us to delete it, whichever comes first. Write to [contact@konradsystems.se](mail) and we remove it.",
          "**Who receives it:** the address stays in our own database on the server described under Hosting and logs. When TheCord opens we write to you once. The mailbox or mail service that sends that message handles your address only to send it, as our processor. The address is passed to no advertiser and to no other service, Clerk included. The message tells you how to have your address deleted.",
        ],
        "To keep the form from being used to flood us, we counted the sign-ups of each caller for an hour under a hash of the caller's network address, made with a secret key, in the table described under Limits (see What we store), and the count is removed when its window has ended more than a day ago. The address itself is not kept there, and we treat the hash as personal data (see What we store). Signing up twice with the same address changes nothing and gets the same answer.",
      ],
    },
    {
      title: "Export and deletion",
      blocks: [
        "Under Settings you download a JSON file: your profile (with the version of the terms you accepted and when), your memberships, your notification settings, the servers you own, details of the files you uploaded, the reports you made (the reason, your line, the server, the time and whether it is handled; the person or message you reported is not named), the people you have blocked, your security log of the last 12 months and the moderation that concerns you, and, for each encrypted direct conversation, an index of the ciphertexts we still hold of it: the number, the time it was stored, the size and a hash, for up to 5,000 per conversation, oldest first. It cannot hold what the server cannot read. Your encrypted messages are on your devices, where you can read and copy them; there is no button yet that saves them to a file. A report about you is not in the file as a matter of course, and nor is the evidence that comes with it, because they hold other people's data and a report can be part of an open matter. You can ask us for them under article 15 by writing to [contact@konradsystems.se](mail). We then send you what they hold about you, with the name of whoever reported and anything else that would show who it was removed, and where we leave something out we tell you what and why. You can download the file five times in an hour.",
        "There you can also delete your data on TheCord and keep the sign-in, or delete the shared sign-in too. This happens in this order:",
        [
          "If you delete the shared sign-in too, everything below happens first and we delete you at Clerk last. If Clerk fails, your data here is already deleted and only the sign-in is left: sign in again and delete it once more, or write to [contact@konradsystems.se](mail).",
          "We delete your account, your memberships, your notification settings, your limit counters, the bans and time-outs you are under, your devices, keys and recovery blob, the group that only your own devices were in with what we hold of it, and every file you uploaded, from the database and from the server's disk.",
          "A server you own is deleted with its icon when you are the only member in it. While it has other members the deletion stops, with a list of those servers and a link to each one's settings: hand the server over to another member, or delete it there, and then delete the account. Your profile picture is deleted with your account.",
          "The encrypted messages you sent stay in the conversations and servers they were sent in, readable to the people there on their devices only and without any link to you, and show as Deleted user. Our ciphertext of them is deleted as said under How long we keep the data. We cannot delete a single message of yours, since we cannot read which one it is, and after that nobody can delete them one by one. We tell you here what article 11 of the GDPR allows us to say: we cannot identify one message as yours. If you want any of them gone, delete it first; the ciphertext of a deleted message goes like that of any other.",
          "The entries in a server's moderation log that name you stay there with no link to you, as Deleted user. They hold the action and the reason and no message text.",
          "If your account has been suspended, our entries about it stay with no link to you. They hold what was done, the reason, the end and the time. If it is suspended when you delete it, the suspension goes on, and we keep the code from your Clerk id described under What we store until it is over.",
          "Your blocks go with the account. The reports you made stay in the queue where they were made, with no link to you, and their evidence goes 90 days after each report was made.",
          "A conversation whose two people are both gone is deleted with its messages.",
        ],
        "The same Clerk account serves Volonto, Dial-In and Drone Delights, so deleting the shared sign-in signs you out of all of them. If you delete only your data on TheCord, the sign-in stays and we end the session you are in. Neither choice removes what those services store.",
        "Deleting your account from the account menu removes only the sign-in. What the sites have stored stays, so delete it on each site first, or write to [contact@konradsystems.se](mail).",
      ],
    },
    {
      title: "Your rights",
      blocks: [
        [
          "**Access (article 15) and portability (article 20):** export your data under Settings, or write to us. What we hold is what this policy lists. The export does not contain the content of your encrypted messages: we hold it only encrypted and cannot read it; you read and copy it on your devices. The export does not hold everything we have about you; for the rest, write to us.",
          "**Rectification (article 16):** your name and email address are copied from Clerk each time you sign in, so a change you make at Clerk reaches us the next time. Write to us if something is wrong and we correct it here.",
          "**Erasure (article 17):** delete the account under Settings, or single messages in the app. What stays after that is listed under Export and deletion. We cannot find one message on request, as we cannot read which it is, and article 11 of the GDPR then lets us decline a request about one particular message. If you give us a way to find it, such as the server and the time, we look into it. The person who wrote it can delete it for everyone in the conversation, and its ciphertext goes like that of any other message. For a message that remains after the writer deleted the account, there is nobody who can delete it one by one.",
          "**Restriction (article 18):** you can ask us to restrict the processing while we check whether your data is correct, or whether your objection weighs more than our interest, and in the other cases the article names.",
          "**Objection (article 21):** you can object to every processing that rests on legitimate interest, that is everything listed under Keeping the service safe, Being able to restore the service after a fault, Being able to show that you accepted the terms, Keeping order in a server, Keeping order in the service and Looking after reports in Why we process the data.",
          "**Withdrawing consent (article 7(3)):** you can take back your consent to the newsletter at any time by writing to us.",
        ],
        "Write to [contact@konradsystems.se](mail). It is free. We answer within one month. If your request is complex or we have many, we can take up to two more months, and we then tell you why within the first month. We may ask you to confirm who you are. You also have the right to complain to the Swedish Authority for Privacy Protection (IMY) at [imy.se](imy), or to the authority in the EU country where you live or work.",
      ],
    },
    {
      title: "Clerk and shared responsibility",
      blocks: [
        "Clerk (USA) handles sign-in for us as a processor, under a data processing agreement. The responsibility is shared:",
        [
          "**Clerk holds the sign-in:** email address, name, your password if you chose one, the link to your Google account if you sign in with Google, and your sessions. TheCord's own second step is not at Clerk.",
          "**We hold the app data:** servers, memberships and ciphertext, and the link to your person at Clerk: Clerk's id, which we store with the email address and name we copied when your account was created.",
          "**When you delete the shared sign-in too** we delete you at Clerk. If you delete only your data on TheCord, Clerk keeps your sign-in. More about how Clerk handles data is in [Clerk's privacy policy](clerk).",
        ],
        "When you sign in with Google, Google learns that you are signing in to our sign-in service and passes your name and email address to Clerk. Google handles that under its own privacy policy.",
        "Clerk loads on the sign-in page, on the invite page and while you are signed in, and not on the pages you only read. The chat itself runs on an address with no Clerk script (see Cookies and browser storage). Your browser contacts Clerk's hosts `clerk.konradsystems.se`, `cdn.protect.clerk.com` and `*.client.protect.clerk.com` (sign-in and protection against abuse), and while you are signed in also `img.clerk.com` (your profile picture). Clerk therefore receives your IP address and technical signals from your browser on those pages. Clerk sees that you sign in, and never a message. The legal basis for the protection against abuse is legitimate interest, article 6.1(f): keeping the sign-in safe from automated attacks. You can object, see Your rights.",
        "Clerk is in the USA. According to Clerk, the transfer rests on the EU-US Data Privacy Framework, to which it is certified, and on the EU standard contractual clauses in its data processing agreement. If the Framework stops being valid, the clauses remain. You can get a copy of the clauses by writing to [contact@konradsystems.se](mail).",
        "A Clerk account that is deleted and made again with the same email address is a new account in TheCord. It is never linked to the old one, and what the old devices held does not follow it.",
      ],
    },
    {
      title: "Security email and Brevo",
      blocks: [
        "When a new device signs in to your account, or a second step, a passkey or your backup codes are added, removed or made, or a backup code is used, or the second step is locked after wrong codes, we send you an email about it; what you set up in one go is told in one email. Brevo (Sendinblue SAS, France) sends it for us as a processor, under a data processing agreement. Brevo receives your email address and the text of the email, which holds the kind of change, the name of the browser (such as Firefox on Linux) and where your security log is. Your IP address is not sent to Brevo. The email holds no links. Brevo puts a tiny invisible picture in it that tells Brevo when the email is opened; our plan there cannot switch that off, and we use it for nothing. If your email app does not load pictures, nothing is told.",
        "The email is sent when the change is made (when you set up your second step it is sent a minute later, so that what you added in that minute is in one email), and if the first try fails we try once more. The change is in your security log whether or not the email arrives. We use Brevo for this email only, never for news or advertising. The legal basis is our legitimate interest in keeping your account safe, article 6.1(f); you can object, see Your rights.",
      ],
    },
    {
      title: "Voice and LiveKit",
      blocks: [
        "Voice runs through LiveKit, a media server that we run ourselves on the same server at Hetzner as the app, with its relay for people on mobile data or behind a home router. It is software we operate, not another company that receives your data. It sees the IP address of everyone in a room, which room they are in and when, whether their microphone is on, which of their devices they are on, and the size and timing of the packets that carry the sound. It cannot hear the call. The sound is encrypted on your device and opened on the devices of the others, and neither this server nor we have the keys. The keys belong to the server the call is held in, so the device of every member of that server could open the sound of a call there if it got hold of the packets, also when that member has not joined the call. The app stores which voice room you are in and whether you have muted yourself or turned the sound off while you are in it, a moderator's mute until it is lifted, and nothing of the sound.",
      ],
    },
    {
      title: "Hosting and logs",
      blocks: [
        "We run TheCord on a server in Germany (Nuremberg) at Hetzner Online GmbH, which is a processor under a data processing agreement. Konrad Dahl administers the server. Servers, memberships and ciphertext sit in the database there and are not sent to any other service.",
        "As web services usually do, our web server logs every request except those to an invite link: time, the IP address with its last part cut off (an IPv4 address keeps its first three numbers, an IPv6 address its first three groups), the host name asked for, method, the address of the page without its query string, status code, size and response time. No headers, cookies or content are logged. The log is used to detect and investigate abuse and attacks, and it is deleted after at most 24 hours.",
        "The domain's name records, which tell a device which address the service has, are held by Cloudflare, Inc. (USA), which is our processor for that under its data processing agreement. Requests from your device to TheCord itself do not pass through Cloudflare: they go straight to our server in Germany, so no message passes through it. The one exception is signing in: the sign-in address that your device contacts (clerk.konradsystems.se) is run by Clerk behind Cloudflare's network, so Cloudflare carries that traffic as a part of Clerk's service. Its name servers see the name that was asked for and the address of the resolver that asked, and a resolver may pass on a shortened form of your own address. According to Cloudflare, the transfer to the USA rests on the EU-US Data Privacy Framework, to which it is certified, and on the EU standard contractual clauses. You can get a copy of the clauses by writing to [contact@konradsystems.se](mail).",
        "Mail you send to [contact@konradsystems.se](mail) is received by Cloudflare's mail routing (USA) and delivered to a Google mailbox (USA), which Google runs under its own privacy policy. Google and Cloudflare are certified under the EU-US Data Privacy Framework.",
        "The server is backed up: the database every night, and the whole server every day at Hetzner. How long the log and the copies are kept is stated under How long we keep the data.",
      ],
    },
    {
      title: "Cookies and browser storage",
      blocks: [
        "TheCord stores something in your browser so that sign-in, the security of your account and your settings work. We use nothing for statistics, analytics or advertising.",
        "**When you only read a page** (the start page, the terms, this policy and the other public pages), TheCord sets no cookie, stores nothing in your browser and loads no script from Clerk.",
        "**When you open the sign-in page or an invite link, and while you are signed in,** Clerk's script runs and this is stored or loaded:",
        [
          "`__client_uat` and `__client_uat_` followed by a short code (Clerk) tell the page whether you are signed in. Clerk sets them for the whole of konradsystems.se, so they also reach the other services Konrad Dahl runs under that name.",
          "**Clerk's protection against abuse** keeps an identifier and some state in your browser's local storage (`__clerk_protect_pid`, `__clerk_protect_st:clerk.konradsystems.se` and `__clerk_environment`) and checks your browser and connection: your browser contacts a host name made for it under client.protect.clerk.com, on several ports. What Clerk collects in these checks is decided by Clerk, and [Clerk's privacy policy](clerk) says how it handles data.",
        ],
        "**While you are signed in,** this is stored as well:",
        [
          "`__session` (Clerk) is your session while you are signed in.",
          "__cf_bm and _cfuvid (Cloudflare, as part of Clerk's service, on clerk.konradsystems.se) tell people from automated traffic; __cf_bm lasts 30 minutes, _cfuvid until you close the browser.",
          "`tc_browser` (TheCord) is a random number we set in your browser when you are signed in. It lets us tell a sign-in from a browser your account has been used in before from one it has not, for your security log and the email about a new device. A hash of it is stored in your security log. It is shared by the main site and the chat address and lasts 400 days, scripts cannot read it and it is sent nowhere else.",
          "`thecord_2fa` is the proof that this sign-in has shown your second step. It is set only after you have entered a code or used a passkey, it is signed, the browser's scripts cannot read it, it is tied to this one sign-in session, and it runs out twelve hours after you last used TheCord.",
          "On the chat's own address, chat.thecord.konradsystems.se, and only when you open the chat, TheCord sets two cookies. `thecord_enter` (TheCord) is a random number that lasts an hour and makes sure the sign-in that is handed to the chat address is handed to this browser and no other; it is removed when it has been used. `thecord_chat` (TheCord) is your sign-in on the chat address, which loads nothing from Clerk and cannot read Clerk's cookies: it is signed, scripts cannot read it, it names you and the Clerk session you signed in with, it stops working as soon as that session ends, and it runs out after seven days at the latest. When it is given, the chat address also sets its own copy of the proof cookie described above, made from the proof of your second step that you showed on the main address (the same person, the same session and the time you showed it), so that you are asked for the step once and not again on the chat address. A browser keeps the two addresses' cookies apart, so the one on the main address never reaches the chat address.",
        ],
        "**When you choose a light or a dark TheCord** in Settings, `theme` (TheCord) remembers it in this browser. It holds the word light or dark, lasts 400 days, reaches the main site and the chat address, and is removed when you choose to follow your device again. We use it to draw the page in the right colours and store nothing about it on your account.",
        "**What we store in your browser ourselves, besides cookies:** `drafts` is the text you have started to write in a channel or a conversation (at most 50), so that it is still in the box when you come back or reload. It is kept for each account apart, stays in your browser, is sent nowhere, and is removed when you send the message, empty the box or sign out. `sound-settings` is the microphone you have chosen for calls and how its sound is treated; it stays in your browser, is sent nowhere, and is removed when you go back to the standard choices. When you sign in from an invite link, `invite-link` keeps the link in that tab until you are back, so that it is not given to the sign-in service, and is then removed. Your notification settings, which channels and servers you have muted, are saved on your account.",
        "The chat runs on its own address, chat.thecord.konradsystems.se, and keeps its state in your browser's IndexedDB on that address (`thecord-e2ee`): your device's keys and the conversations it can read, sealed with AES-256-GCM under a key that the browser holds and cannot be asked to hand out. The chat page loads no script from anyone else. A service worker on that address keeps the build you have been given in two caches of the browser: `thecord-build-pin` holds the signed list of the hash of every file of the build, its signature and the key that checks it, plus a newer signed list while it waits for you to accept it, and `thecord-build-files` holds the files of the build that passed the check, so that a changed file is noticed before it runs. All of it stays in your browser and is sent nowhere; it goes when you remove the device in Settings, clear the site's data or delete the browser's profile.",
      ],
    },
    {
      title: "Changes",
      blocks: [
        "We update this policy when the service or the processing changes. The latest version is always on this page, and the date at the top says when it applies from. When the terms change in a way that matters, TheCord asks you to read them again and accept them before you continue.",
        "29 December 2026: we corrected this policy to match what the app does. If you lose every device, your message history is gone, even if you have your recovery key. The data export does not contain your encrypted messages, and no button saves them to a file yet. The app cannot yet send us a signed copy of an encrypted message. We also added facts that were missing about notifications to a closed browser, cookies, files, old direct messages, mail to us and requests from authorities.",
        "30 December 2026: calls are now end-to-end encrypted, and this policy says so. It also says what the server still sees of a call, and that every member of a server has the keys to the calls held there.",
        "31 December 2026: the messages and files that were stored readably before encryption are deleted, and the app can no longer store any. This policy now says when the last backup of them runs out, and the data export and the reports no longer mention them. When you sign in from an invite link, the link waits in your own tab, and Clerk no longer gets it. This policy now also says that the names of servers and channels are encrypted; before, it said that they never were. A report about the owner of a server now also reaches the person who runs TheCord. We now count how much encrypted data each person stores in a day. TheCord is open to everyone, so the newsletter sign-up takes no new addresses, and this policy says what happens to the ones we have. We can now suspend an account, and this policy says what we store when we do, and what we keep if you delete the account meanwhile.",
        "1 January 2027: this policy now says that Clerk keeps your password if you sign in with an email address and a password. Before, it only said that we store none.",
        "1 January 2027: this policy now says that your device tells the server who you mention or reply to in a channel. It has worked that way since notifications to a closed browser came, and this policy did not say it.",
        "1 January 2027: you can choose a light or a dark TheCord, and a cookie remembers it in your browser. The switch Show blocked actions is gone, and so is what it saved in your browser.",
      ],
    },
  ],
};

export const terms: LegalDoc = {
  title: "Terms of use",
  description: "The terms for using TheCord: your account and keys, content and conduct, what we can and cannot do because it is encrypted, and what we are responsible for.",
  applies: APPLIES,
  sections: [
    {
      title: "Who provides the service",
      blocks: [
        "TheCord is a small social platform with closed chat servers. It is run by Konrad Dahl as a private person, and in these terms \"we\" means him. The service is free. You reach us at [contact@konradsystems.se](mail), in Swedish or English.",
      ],
    },
    {
      title: "Account and sign-in",
      blocks: [
        "To use TheCord you sign in through Clerk, with a Google account or with an email address and a password. Your account in TheCord is created at the first thing you save, when you start setting up your second step. The account is personal, and you are responsible for the details being your own and for your sign-in. You must be at least 13 years old to use TheCord. If you are under 18, your parent or guardian must have agreed to these terms before you accept them.",
        "After Clerk has signed you in, TheCord asks for its own second step, an authenticator app or a passkey, before the app opens. It protects your account in TheCord alone, and you are responsible for keeping it, and your backup codes, to yourself.",
        "TheCord is end-to-end encrypted: your devices hold the keys to your conversations, and we hold none. You are responsible for your devices and for your recovery key. If you lose every device, your history is lost and we cannot restore it, even with the recovery key.",
        "You accept these terms on the screen that comes after your first sign-in: you tick the box for the terms, confirm your age and press Accept and continue. We ask you again when the terms change in a way that matters. How we handle personal data is described in the [privacy policy](privacy).",
      ],
    },
    {
      title: "Conduct and moderation",
      blocks: [
        "You may not post illegal content, threaten or harass other people, send spam or try to get into accounts, servers or systems that are not yours. The [community guidelines](guidelines) are part of these terms and say more about what is not allowed.",
        "Servers are moderated by their owners and moderators. They can remove, ban and time out members according to their role, approve who joins, and the owner can delete the server. They cannot read what is not theirs: a conversation is readable only to the people in it. They act on what people report to them and on what they see themselves as members. Someone who breaks the terms can be removed or banned from a server, and we can suspend or delete accounts that abuse the service.",
        "Because we cannot read the conversations, we act on what people report or tell us and on what we can see, such as names and pictures. What we can do is remove a person from a server, suspend or delete an account and delete a server. We cannot remove a single message from the devices of the people who have it. We can remove the person, the account or the server the message belongs to, which stops it from being sent on to anyone else. We cannot reach a copy that is already on someone's device.",
      ],
    },
    {
      title: "Content we may remove, and how we decide",
      blocks: [
        "These limits apply to everything you post on TheCord: messages, files, pictures, names and descriptions. The [community guidelines](guidelines) list what is not allowed: illegal content, threats and harassment, hate, sexual content involving minors, spam and scams, doxxing, impersonation, and attacks on accounts and servers.",
        "**Who decides.** In a server, its owners and moderators decide, according to their roles, and the person who runs TheCord decides for the whole service. Messages, files and calls are end-to-end encrypted, and we can neither read nor hear them. We can see people's names, descriptions, topics, pictures and who is a member of what, and the name of a server or a channel only until the owner's device has encrypted it. Because we cannot read the conversations, we act on what people report or tell us and on what we can see, such as names and pictures.",
        "**What we can do.** Remove content, remove a member from a server, ban or time out a member, suspend or delete an account, and delete a server. We act with care and in proportion to the breach. A serious breach, such as sexual content involving minors or threats of violence, can lead to deletion of the account at once, with no warning first. We cannot remove a single message from the devices of the people who have it. We can remove the person, the account or the server the message belongs to, which stops it from being sent on to anyone else. We cannot reach a copy that is already on someone's device.",
        "**If you disagree.** Write to [contact@konradsystems.se](mail), say which decision it is and why you think it is wrong. We look at the matter again, with what you add, and we aim to answer in writing within a reasonable time. When the matter is about your personal data, you can also complain to the Swedish Authority for Privacy Protection (IMY).",
      ],
    },
    {
      title: "Your content",
      blocks: [
        "What you write is yours. Because it is encrypted on your device, we cannot read it, and you give us no right to. You give us the right we need to store it as ciphertext and pass it to the members of the conversation where you wrote it, so that they can read it on their devices. You are responsible for being allowed to post what you write. The right lasts as long as the ciphertext exists. If you delete a message it ends for that message. If you delete your account, your messages stay without any link to you, and the right applies to them until the conversation or the server is deleted.",
        "When you report, you let us read what you put in the report and keep it with the report, as the [privacy policy](privacy) describes. When someone reports you, what they tell or quote to us may include what you wrote, and we read it for the report.",
      ],
    },
    {
      title: "Removal and ending your account",
      blocks: [
        "You can end your use at any time by deleting your account under Settings. What then happens to your data is described in the [privacy policy](privacy). Owners and moderators can remove members from their servers and ban or time out members, and we can delete servers and accounts that break these terms. If you disagree with a decision, see Content we may remove, and how we decide.",
      ],
    },
    {
      title: "The service as it is",
      blocks: [
        "TheCord is a personal project and is provided as it is, with no guarantee that it is always available, free of faults or fit for a particular purpose. We can change or end it, and data can be lost. If you lose every device, your history is lost and we cannot restore it, even with the recovery key. Keep your own copy of anything that matters to you; there is no export of encrypted messages to a file yet.",
      ],
    },
    {
      title: "Liability",
      blocks: [
        "We are not liable for indirect damage that arises when you use TheCord, and our liability is limited as far as Swedish law allows. This does not apply to damage we cause intentionally or through gross negligence, and the terms do not limit rights you have under mandatory law.",
      ],
    },
    {
      title: "Changes",
      blocks: [
        "We can change these terms when the service, the law or our practice changes. When a change is significant, TheCord tells you on the screen that comes before you continue, and you accept the new terms to keep using the service. If you do not accept, you can export your data and delete your account from the same screen. The latest version is always on this page, and the date at the top says when it applies from.",
        "29 December 2026: we corrected these terms to match what the app does. If you lose every device, your history is lost, even if you have the recovery key. There is no export of encrypted messages to a file yet, and a report does not yet carry a signed copy of the message. The community guidelines, which are part of these terms, now say how we act on a report without one.",
        "30 December 2026: these terms now say that calls are end-to-end encrypted, as messages and files are. Nothing you agreed to has changed, so nobody is asked to accept them again.",
        "1 January 2027: these terms now say that you can also sign in with an email address and a password. Nothing you agreed to has changed, so nobody is asked to accept them again.",
      ],
    },
    {
      title: "Governing law and contact",
      blocks: [
        "Swedish law applies to these terms. Send questions about them and about the service to [contact@konradsystems.se](mail).",
      ],
    },
  ],
};

export const guidelines: LegalDoc = {
  title: "Community guidelines",
  description: "What is not allowed on TheCord, what server owners and moderators do, and what happens when the rules are broken, in a service where we cannot read the conversations.",
  applies: APPLIES,
  sections: [
    {
      title: "About these guidelines",
      blocks: [
        "TheCord is made of closed chat servers where people talk to each other. These guidelines say what we expect from everyone who uses it. They are part of the [terms of use](terms), and the terms say what happens when they are broken.",
      ],
    },
    {
      title: "Who can use TheCord",
      blocks: [
        "You must be at least 13 years old to use TheCord, as the [terms](terms) state. We can delete an account that belongs to someone younger. If you know of one, tell us on the page [Report a problem](report).",
      ],
    },
    {
      title: "What is not allowed",
      blocks: [
        "None of this is allowed anywhere on TheCord: in messages, in server names or in anything else you post.",
        [
          "**Illegal content:** anything that breaks Swedish law.",
          "**Threats and harassment:** threatening people, following up on someone who wants to be left alone, and sending a person unwanted messages again and again.",
          "**Hate:** attacking or degrading people because of their ethnic origin, skin colour, religion, sex, gender identity, sexual orientation or disability.",
          "**Sexual content involving minors:** any such content, in any form. We cannot see inside an encrypted conversation to remove it, so we act on reports and notices. We weigh them with what else we know, and when we conclude that the content is there we remove the account and the server it belongs to and can report it to the police.",
          "**Spam and scams:** unwanted mass messages and ads, misleading links, and tricking people into handing over money, passwords or personal details.",
          "**Doxxing:** sharing someone else's private details, such as home address, phone number, ID number or email address, without their consent.",
          "**Impersonation:** pretending to be another person, a moderator or TheCord.",
          "**Attacks on accounts and servers:** trying to get into accounts, servers or systems that are not yours, or to break or overload TheCord.",
        ],
      ],
    },
    {
      title: "What owners and moderators do",
      blocks: [
        "Servers are moderated by their owners and moderators, as the [terms](terms) say. An owner can remove, ban and time out members, approve who joins, and delete the server. A moderator can remove, ban and time out guests, and approve who joins. They read only what they are members of, like everyone else: no role has a way to read what is not theirs. We expect them to:",
        [
          "act on content that breaks these guidelines by removing the person who posted it from the server, and report it to us when it is illegal",
          "apply the rules in the same way to every member, and never use the tools to harass anyone",
          "give a true reason when they ban or time out someone, which the person reads; every reason is kept in the server's moderation log",
          "give the moderator role only to people they trust, and share the invite link only with people they want in the server",
          "send what they cannot or should not handle themselves to us: illegal content, threats of violence and anything involving minors, as described under [Report a problem](report)",
        ],
        "An owner answers for the server. If breaches are allowed to stand in a server, we can delete the server, as the terms allow.",
      ],
    },
    {
      title: "What happens when the rules are broken",
      blocks: [
        "Owners and moderators can remove, ban or time out the person in their server. We can suspend or delete the account of someone who abuses the service, and delete servers that break the terms. Neither they nor we can delete one message from the devices of the people who have it.",
        "How firmly we act depends on how serious the breach is. Serious breaches, such as sexual content involving minors, threats of violence or an attempt to break into other people's accounts, can lead to deletion of the account at once and to a report to the police. We do not promise a warning first.",
        "If you think a decision of ours is wrong, you can disagree with it: write to [contact@konradsystems.se](mail), as Content we may remove, and how we decide in the [terms](terms) describes, and we look at it again.",
      ],
    },
    {
      title: "See something that breaks the rules",
      blocks: [
        "Report it from the app: press the three dots on the member, in the member list or in the bar of the conversation, pick a reason and say in your line what happened. You can also write to [contact@konradsystems.se](mail) and quote the message. The app cannot yet send us a signed copy of an encrypted message. Read what a report sends, and for how long we keep it, on the page [Report a problem](report). Content you think is illegal can also be reported on [Notice and action](notice).",
      ],
    },
  ],
};

export const report: LegalDoc = {
  title: "Report a problem",
  description: "How to report abuse, illegal content or a security problem on TheCord, what a report sends us, how long we keep it, and what we do with it.",
  applies: APPLIES,
  sections: [
    {
      title: "Report abuse or illegal content",
      blocks: [
        "For an ordinary rule break in a server, the server's owner or moderators can often act fastest. Write to us when the content is illegal, when it involves threats or minors, when the moderators do not act, or when the owner is the problem.",
        "We cannot read the conversations, so we cannot check a description or a screenshot against the message itself. Send it anyway: say who, where and when. We weigh it together with what else we know. Writing to us is how you tell us about a server, a person or a picture or a name, which are not encrypted. Write to [contact@konradsystems.se](mail) and include:",
        [
          "the name of the server",
          "the invite link to the server, or the display name of the person",
          "a description of what happened and why you think it breaks the [community guidelines](guidelines) or the [terms](terms)",
        ],
        CHILD_ABUSE_WARNING,
        "The page [Notice and action](notice) says what a notice about illegal content should hold, what we do with it and how to disagree with what we decide.",
      ],
    },
    {
      title: "Report inside TheCord",
      blocks: [
        "You can report a person without leaving the app. Press the three dots on a member in the member list or in the bar of a conversation. A single encrypted message cannot be reported from the app: report the person who wrote it, and say in your line what was written, where and when.",
        [
          "**What it sends.** A report of a person sends us who you report, the server if you report from one, your reason and your line. It takes nothing from the conversation by itself.",
          "**Who reads it.** A report of a message or a member in a server goes to the owner and the moderators of that server, on a page of their own. They see who reported, the reason and your line. A report about the owner of a server goes to its moderators, if it has any, and to the person who runs TheCord. A report of a direct message, or of a person you met only in a conversation, goes to the person who runs TheCord, and to nobody else.",
          "**The person you report** is not shown your report and is not told who made it. If an owner or a moderator bans or times out the person, the person reads the reason. A report about a moderator or an owner is not shown to that person.",
        ],
        "Writing to us is still the way when the content is illegal, when it involves threats or minors, when the moderators do not act, or when the owner is the problem.",
      ],
    },
    {
      title: "Report a direct message",
      blocks: [
        "Only the two people in a direct message can read it, so the owners and moderators of a server cannot act on one, and neither can we without your help. Report the person with the three dots in the bar of the conversation and say what happened, or write to [contact@konradsystems.se](mail) and quote the message. We never look at the rest of a conversation. If you want to tell us more, write to [contact@konradsystems.se](mail) and include:",
        [
          "the display name of the other person, and the name of a server you both belong to",
          "roughly when the message was sent",
          "a description of what happened and why you think it breaks the [community guidelines](guidelines) or the [terms](terms)",
        ],
        "We cannot read the conversations, so we cannot check a description or a screenshot against the message itself. Send it anyway: say who, where and when. We weigh it together with what else we know.",
        CHILD_ABUSE_WARNING,
        "You can also stop the messages yourself. Block the person from a message, from the member list or with the three dots in the bar of a conversation: neither of you can then open a conversation with the other or send a message in one, you can still read what was sent, and their messages in servers are hidden from you behind a notice you can open. They are not told. You take the block back under Settings.",
      ],
    },
    {
      title: "Report a security problem",
      blocks: [
        "A weakness in TheCord itself, for example a way to read other people's messages or to act with a role you do not have, goes through the repository's private vulnerability reporting: open the [Security tab on GitHub](security) and choose Report a vulnerability. You can also write to [contact@konradsystems.se](mail).",
        "Do not post the weakness publicly, and test only against your own account and your own data.",
      ],
    },
    {
      title: "What we do with a report",
      blocks: [
        "We read every report, look at the person and the server it points to and at any message text it holds, and decide what to do under the [terms](terms) and the [guidelines](guidelines): remove a member from a server, suspend or delete an account, or delete a server. We may write back to ask for more details. We cannot delete the one message from the devices that hold it.",
        "TheCord is run by one person, so we cannot promise how fast we answer.",
      ],
    },
    {
      title: "How long we keep a report",
      blocks: [
        [
          "**The report itself** (who reported, who was reported, the reason, your line, the time and who handled it) is kept as long as the server exists; a report outside any server until the person who runs TheCord has handled it and removes it.",
        ],
        "Where the law requires us to keep or hand over something longer, we do what it requires. Questions about a report go to [contact@konradsystems.se](mail).",
      ],
    },
    {
      title: "Your name stays with us",
      blocks: [
        "We do not tell the reported person who reported them. The owners and moderators of a server, and the person who runs TheCord, see who made the report they read, and nobody else does. The exceptions are information that the law requires us to give to an authority or a court, and what the reported person is entitled to under article 15 of the GDPR when the reporter's interest in staying unnamed does not outweigh theirs. We weigh that for each request and tell the reported person if we hold something back.",
      ],
    },
    {
      title: "If someone is in danger",
      blocks: [
        "If someone is in immediate danger or a crime is under way, call the police first: **112** in Sweden. TheCord is not an emergency service, and we cannot answer in minutes.",
      ],
    },
  ],
};

export const notice: LegalDoc = {
  title: "Notice and action",
  description: "How to tell us about illegal content on TheCord, what a notice should hold, what we can and cannot do in an encrypted service, and how to disagree.",
  applies: APPLIES,
  sections: [
    {
      title: "Who to tell",
      blocks: [
        "Write to [contact@konradsystems.se](mail). It is the one address for notices of illegal content, for people who use TheCord and for authorities. Konrad Dahl runs the service as a private person and reads it himself, in Swedish or English.",
        "For an ordinary rule break in a server, its owner or moderators can often act fastest, and you can report a person inside the app, as [Report a problem](report) describes. This page is for content you think is illegal.",
      ],
    },
    {
      title: "What a notice should hold",
      blocks: [
        [
          "**Where it is:** the link to the message (press Copy link to message on it), or, for a person, a picture or a name, the name of the server and the display name of the person, and the link to the server if you have it. A report made inside the app holds this for you.",
          "**Why it is illegal:** your own explanation of which content you mean and why you think it breaks the law.",
          "**Who you are:** your name and an email address we can answer to. You need not give your name when the notice concerns a child sexual abuse offence.",
          "**That you mean it:** a line saying that you believe in good faith that what you wrote is accurate and complete.",
        ],
        "A notice without these is still read. We may write back and ask for what is missing.",
      ],
    },
    {
      title: "What we do",
      blocks: [
        "We aim to confirm that we have received the notice. We then look at the content and decide, with care, under the [terms](terms) and Swedish law. The decision is one of these: remove the content, remove a member from a server, suspend or delete an account, delete a server, or take no action.",
        "We aim to tell you what we decided and why. When we remove content or an account, we aim to tell the person it concerns what we removed and why, unless the law or an authority forbids it or it would put someone at risk.",
        "TheCord is run by one person, so we cannot promise how fast we answer. Content that involves a child, or a threat to someone's life, comes first.",
      ],
    },
    {
      title: "What we can see",
      blocks: [
        "Messages, files and calls are end-to-end encrypted, and we can neither read nor hear them. We can see people's names, descriptions, topics, pictures and who is a member of what, and the name of a server or a channel only until the owner's device has encrypted it. We cannot read the conversations, so we cannot check a description or a screenshot against the message itself. Send it anyway: say who, where and when. We weigh it together with what else we know.",
        CHILD_ABUSE_WARNING,
        "What we can then do is remove a person from a server, suspend or delete an account, or delete a server. We cannot delete the one message from the devices that hold it. We can remove the person, the account or the server the message belongs to, which stops it from being sent on to anyone else. We cannot reach a copy that is already on someone's device.",
      ],
    },
    {
      title: "If you disagree",
      blocks: [
        "If we decide against you, you can answer with more information and we will look at it again; write to the same address. You also have the right to complain to the Swedish Authority for Privacy Protection (IMY) at [imy.se](imy) when the matter is about your personal data.",
      ],
    },
    {
      title: "Notices that are not true",
      blocks: [
        "A notice that is plainly unfounded, or sent again and again to harass someone, can be left unanswered, and we can act against the account that sends it.",
      ],
    },
    {
      title: "Authorities",
      blocks: [
        "An authority that has a legal basis can ask us for information or for action at the same address. We answer what the law requires and no more.",
      ],
    },
    {
      title: "If someone is in danger",
      blocks: [
        "If someone is in immediate danger or a crime is under way, call the police first: **112** in Sweden. TheCord is not an emergency service.",
      ],
    },
  ],
};
