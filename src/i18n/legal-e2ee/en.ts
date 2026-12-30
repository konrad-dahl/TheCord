import { dictionary, type LegalDoc } from "../dictionary";
import { blockAt, derive, item, listAt, sectionOf } from "./derive";

/**
 * The English texts of the encrypted service (D-0417, D-0423), shown instead of the ones in dictionary.ts from the day
 * `E2EE_ENABLED=true` (see ./index.ts). They begin from the texts of the service as it runs today and change only what
 * encryption changes. The Swedish texts (./sv.ts) hold the same sections, blocks and list lengths.
 */
export const APPLIES = "Applies from 2026-12-29";
/** The privacy policy has a date of its own: a change to it alone asks nobody to accept again. */
export const PRIVACY_APPLIES = "Applies from 2026-12-30";

/** Beside every invitation to send us something: holding or viewing such a picture is itself a crime. */
const CHILD_ABUSE_WARNING = "Never send us a picture, video or file that shows sexual abuse of a child, not even as a screenshot for proof. Tell us where it is. You can also tip off the police (114 14) or ECPAT's hotline (ecpat.se/hotline).";

const base = dictionary.en;
const storeList = listAt(sectionOf(base.privacy, "What we store").blocks, 0);
const keepList = listAt(sectionOf(base.privacy, "How long we keep the data").blocks, 1);
const whyBase = sectionOf(base.privacy, "Why we process the data").blocks;
const interests = listAt(whyBase, 2);
const rightsBase = sectionOf(base.privacy, "Your rights").blocks;
const rightsList = listAt(rightsBase, 0);

/** The blocks of Why we process the data: today's, with the item on reports widened to the evidence that comes with one. */
const contract = blockAt(whyBase, 0, "We process the data").replace(
  "and your request to join a server.",
  "and your request to join a server, your devices and keys, your recovery blob, presence and typing, invite links and the history your own devices send each other.",
);
const whyBlocks = whyBase.map((block, index) =>
  index === 0
    ? contract
    : index === 2
    ? [
        ...interests.slice(0, 4),
        "**Looking after reports:** a report is read to decide whether a message or a person breaks the guidelines or the law. The evidence that comes with a report (the signed message and the key log, kept for 90 days) and its commitment rest on the same interest: being able to act on a report and to show afterwards what was reported and what was done. Our interest, and that of the people who use the server, is a place that is safe to be in. Where the law obliges us to act on a notice of illegal content (the act on responsibility for electronic bulletin boards), or an authority has a legal basis to order us to hand something over, the basis is legal obligation under article 6.1(c), and what we can hand over is what this policy says we hold.",
      ]
    : block,
);

export const privacy: LegalDoc = derive(base.privacy, {
  applies: PRIVACY_APPLIES,
  description: "What TheCord stores about you, what the encrypted service still lets the server see, why, for how long, and how to export or delete it.",
  replace: {
    "In short": {
      title: "In short",
      blocks: [
        [
          "TheCord is end-to-end encrypted. Messages and files are encrypted on your device, and only the people in a conversation can read them. Konrad Dahl cannot, and nor can anyone who gets hold of the server or its backups. The page that holds the keys is delivered by our server each time; see The limit of a web client under What encryption protects, and what it does not.",
          "The keys are on your devices. If you lose every device, your history is gone and we cannot bring it back, even if you still have your recovery key.",
          "The server still sees who is in which conversation, when something is sent and about how large it is, your name and picture, and the names of servers and channels. It does not see what you write.",
          "Your sign-in goes through Clerk (USA), and the domain's name records are held by Cloudflare (USA). Security emails are sent by Brevo (France). The server is in Germany.",
          "You can download your data and delete your account under Settings. You can complain to the Swedish Authority for Privacy Protection (IMY) at [imy.se](imy).",
        ],
        "**Your right to object.** Where we process your data because it is in our legitimate interest, you can object at any time. We then stop, unless we can show a compelling reason that weighs more than your interest (article 21 of the GDPR). Write to [contact@konradsystems.se](mail). The details are under Why we process the data and Your rights.",
        "The rest of this page says the same in detail.",
      ],
    },
    Controller: {
      title: "Controller and contact",
      blocks: [
        "TheCord is a small social platform for closed groups. Konrad Dahl runs it as a private person, and he is the controller of the data in the service.",
        "The one address for everything is [contact@konradsystems.se](mail): questions about personal data, requests to have your data corrected, handed over or deleted, notices of illegal content (see [Notice and action](notice)) and questions from authorities. We write back in Swedish or English.",
      ],
    },
    "What we store": {
      title: "What we store",
      blocks: [
        [
          item(storeList, 0, "**Account:**"),
          item(storeList, 1, "**Second step:**"),
          item(storeList, 2, "**Acceptance of the terms:**"),
          "**Servers and channels:** the server's name, its invite code, whether guests may post and when it was created; for each channel its name, its place in the list, its topic if it has one, whether it is private and, for a private channel, who may read it. They are not encrypted: the server needs them to work.",
          item(storeList, 4, "**Memberships:**"),
          "**Invites and join requests:** an invite link has a secret code, the server it opens, who made it, when it runs out, how many times it may be used and has been used, and whether it was withdrawn. The name of the server on the card of an invite is sealed on the device of whoever made the link, under a key that stays in the part of the address after the # and never reaches us. Every new member of a server is approved by its owner or moderators, so when you join with a link your request to join is stored with the server, your account and the time. An approved request is deleted when the member is added. A refused request is kept, with who refused it and when, and still shows to you as waiting, so that the same request cannot be made again.",
          item(storeList, 6, "**Sign-in methods:**"),
          "**Messages, replies, edits, reactions and files, as ciphertext:** for each one the server holds an encrypted blob of bytes, the group it belongs to, its number in the group, the time it arrived and its size (padded to a fixed step, so the size says little). It does not hold the text, the kind (a message, an edit, a deletion, a reaction), the name or the type of a file, or any key. A file is stored encrypted and padded to one of a few standard sizes, and with it we keep the account that uploaded it, the conversation or channel it was put in, when it was uploaded and when the message with it was sent. Which account sent a message is known to the server while the request is being made, and is not stored with the message. The web server's log keeps, for at most 24 hours, the time, the address with its last part cut off and the page of each request, so for that time it can show that a request came from a network when a message arrived.",
          "**Devices and keys:** for each of your devices, its id, its certificate (your identity's public key and a signature over the device's public key; your identity is your own set of keys, which is how the people you talk to know it is you), the one-time public keys it has published so that others can add it to a conversation, the commits and welcome messages that add and remove devices (encrypted to the devices they concern), and a signed log of the changes to your list of devices. These are public keys and signatures: no private key leaves your device. For each device and each conversation it is in, we also store how far it has fetched (the number of the last message and of the last change to the group), so that we know what can be deleted. A new device's request to join is kept for ten minutes.",
          "**Recovery:** the recovery blob, which is your identity key sealed in your browser under the recovery key (we never hold that key, so the blob cannot be opened here), a hash of a proof that releases it, the time you confirmed the warning about lost devices and keys, the number of wrong tries and the time a lock ends.",
          item(storeList, 10, "**Pictures:**"),
          "**Read markers and presence:** in a server, for each channel you have read, the time you have read up to; we keep it to show what is new to you. In a direct conversation your read marker is sent as an encrypted message to your own devices, and the server sees only that one arrived. Whether you are online, idle or typing is kept in the memory of the running server while you are connected and is never written to the database or the backups.",
          "**Voice:** which voice room you are in, and whether you have muted yourself or turned the sound off, for as long as you are in it. The sound itself is end-to-end encrypted and is not stored.",
          "**Moderation:** when an owner or a moderator bans or times out a member, removes a member, or the owner changes a member's role, hands the server to another member, makes a new invite code or restarts a broken encrypted group, the server writes one entry in its moderation log: what was done, who did it, who it was about, the reason they gave and the time (and, for a time-out, how long it lasts, and for a change of role, the role). A ban also keeps the role the person had, so it can be lifted under the same rules, and a time-out keeps the time it ends. The log holds no message text.",
          "**Blocks:** when you block someone we store the two accounts and the time.",
          "**Reports:** the app has no button yet that sends us a signed copy of an encrypted message. If one reaches us, we check its signature and keep that evidence for 90 days. We keep, for as long as the report exists, who reported, who was reported, the server it concerns if any, for a report of a message the group and its number in the group, the reason you picked from the list, your own line if you wrote one (up to 300 characters), the time, who handled it and when, and a commitment: a hash of the signed message and the head of the key log, which says nothing of the message but lets anyone who still holds it show that it is the one reported. A report of a person holds no message. We keep no other copy of the text of an encrypted message. A report of an older message that we can still read holds a copy of its text. In a server the copy is deleted when the server's old messages are purged; otherwise it stays as long as the report exists.",
          item(storeList, 15, "**Notification settings:**"),
          "If you turn on notifications to a closed browser, we keep your browser's push address, its two keys and your language until you turn them off or delete your account. When a message arrives we send an encrypted signal with no sender and no text through your browser maker's push service (for example Google, Mozilla, Apple or Microsoft), which sees that a signal went to your browser and when, and may process that outside the EU.",
          item(storeList, 16, "**Limits:**"),
        ],
        "We store no password. The app and its database hold no location data and no readable IP addresses. So that nobody can flood the newsletter sign-up, we count the sign-ups of each caller under a hash of the caller's network address, made with a secret key. We treat that hash as personal data, and it is removed once a day has passed since its hour ended; the clean-up runs when someone next signs up, so on a quiet day it can take longer. The security log keeps a one-way hash of each browser's own id. The web server's log and the voice server do see addresses, as described under Hosting and logs and Voice and LiveKit. What the server can still see of how you use TheCord is listed under What the server still sees.",
      ],
    },
    "Why we process the data": {
      title: "Why we process the data",
      blocks: whyBlocks,
    },
    "Who sees what": {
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
          "**Reports:** a report of a message in a server, or of a member of it, is read by the owner and the moderators of that server, who see who reported it, the reason, your line and, where one has reached us, the message as its author signed it, with any key to a file attached to it. A report of a direct message, or of a person you met only in a conversation, is read only by the person who runs TheCord, since only the two people in a conversation can read it. The person who is reported is not shown a report about them as a matter of course and is not told who made it. Nobody besides those who read the report is told your name. A report discloses the message you report, and only that message, to those who read it: the rest of the conversation stays unreadable to us.",
        ],
        "We do not sell the data and do not use it for advertising.",
        "We hold no key to your messages. If an authority with a legal basis asks, we hand over only what we hold, which this policy lists, and we cannot decrypt it.",
      ],
    },
    "How long we keep the data": {
      title: "How long we keep the data",
      blocks: [
        "What you put into the service stays until it is deleted, with no fixed deletion period. The exception is the encrypted messages on our server, which we delete as said below:",
        [
          item(keepList, 0, "**Account:**"),
          item(keepList, 1, "**Second step:**"),
          item(keepList, 2, "**Acceptance of the terms:**"),
          item(keepList, 3, "**Membership:**"),
          item(keepList, 4, "**Join requests:**"),
          item(keepList, 5, "**Invite links:**"),
          item(keepList, 6, "**Sign-in methods:**"),
          "**Read markers:** until you are removed from the server, the channel is deleted or you delete the account. In a direct conversation a read marker is a message in the group of your own devices, and its ciphertext is deleted like that of any message, and at the latest when the account is deleted.",
          "**Presence and typing:** not stored. They exist while you are connected, and a few seconds after you close the last tab nothing is left.",
          "**Messages, replies, edits and reactions:** we delete the ciphertext of each from our server once every device in the conversation has fetched it and it is at least 30 days old; a job does this once a day. The same goes for the changes that add and remove devices. A device that has not been opened holds back what was sent after it joined, until it is opened or removed. It all goes at once, whatever its age, when a conversation is deleted (a direct conversation: when both accounts are gone), a private channel is deleted or a server is deleted. The public channels of a server share one group, and we cannot tell them apart in it, so deleting a public channel does not delete the ciphertext of its messages: it goes by the 30-day rule. An edit and a deletion are themselves encrypted messages, which the server cannot tell from any other, so deleting a message does not remove its ciphertext at once; the devices of the people in the conversation stop showing it. **Files** are stored apart from the messages: a file's ciphertext is removed when its message is deleted, when its conversation, channel or server is deleted and when the account that stored it is deleted. On a device a message stays until it is deleted, the device is removed or the browser's data is cleared. A copy someone has already made by a screenshot is theirs. A copy sent to us in a report is kept as described under Reports.",
          "**Direct messages:** the same, with the conversation. If you delete your account, the encrypted messages you sent stay in the other person's conversation, readable on their devices only, and show as Deleted user. A conversation is deleted, with all the ciphertext we hold of it, when both people's accounts are gone.",
          "**Devices and keys:** a device's certificate and key packages until you remove the device or delete the account (a one-time key package is handed out once, and expires at the latest 90 days after it was published); your signed key log until you delete the account.",
          "**Recovery:** until you replace the recovery key or delete the account.",
          item(keepList, 13, "**Pictures:**"),
          item(keepList, 14, "**Bans and time-outs:**"),
          item(keepList, 15, "**Moderation log:**"),
          "**Blocks:** until you take the block back or either of you deletes the account.",
          "**Reports:** the evidence that came with a report (the signed message and the key log) is deleted 90 days after the report was made, whether or not it has been handled. The report itself, with the reason, your line, who was reported, who handled it, the group and number of the reported message and the commitment, stays as long as the server exists, and a report outside any server until the person who runs TheCord has handled it and removes it. If you delete your account, the reports you made stay without any link to you and show as Deleted user, and the reports about you stay without any link to you. A report is part of how a server and the site look after their members. If you ask us to delete a report about you, we assess it on its own and give you our reason if we keep it, for example that it is needed to deal with an open matter or to defend a legal claim.",
          item(keepList, 17, "**Servers:**"),
          item(keepList, 18, "**Notification settings:**"),
          item(keepList, 19, "**Limit counters:**"),
          item(keepList, 20, "**Newsletter sign-up:**"),
          item(keepList, 21, "**Security log:**"),
          item(keepList, 22, "**Server log:**"),
          item(keepList, 23, "**Database log:**"),
          item(keepList, 24, "**Backups:**"),
        ],
        "If an authority with a legal basis orders us to keep something, we keep it as long as the order says, even past the times above.",
      ],
    },
    "Export and deletion": {
      title: "Export and deletion",
      blocks: [
        "Under Settings you download a JSON file: your profile (with the version of the terms you accepted and when), your memberships, your notification settings, the servers you own, the older messages you wrote that we can still read, your reactions, mentions of you, read markers, details of the files you uploaded, the reports you made (the reason, your line, the server, the time and whether it is handled; the person or message you reported is not named), the people you have blocked, your security log of the last 12 months and the moderation that concerns you, and, for each encrypted direct conversation, an index of the ciphertexts we still hold of it: the number, the time it was stored, the size and a hash, for up to 5,000 per conversation, oldest first. It cannot hold what the server cannot read. Your encrypted messages are on your devices, where you can read and copy them; there is no button yet that saves them to a file. A report about you is not in the file as a matter of course, and nor is the evidence that comes with it, because they hold other people's data and a report can be part of an open matter. You can ask us for them under article 15 by writing to [contact@konradsystems.se](mail). We then send you what they hold about you, with the name of whoever reported and anything else that would show who it was removed, and where we leave something out we tell you what and why. You can download the file five times in an hour.",
        "There you can also delete your data on TheCord and keep the sign-in, or delete the shared sign-in too. This happens in this order:",
        [
          "If you delete the shared sign-in too, everything below happens first and we delete you at Clerk last. If Clerk fails, your data here is already deleted and only the sign-in is left: sign in again and delete it once more, or write to [contact@konradsystems.se](mail).",
          "We delete your account, your memberships, your notification settings, your limit counters, your read markers, the bans and time-outs you are under, your devices, keys and recovery blob, the group that only your own devices were in with what we hold of it, and every file you uploaded, from the database and from the server's disk.",
          "A server you own is deleted with its icon when you are the only member in it. While it has other members the deletion stops, with a list of those servers and a link to each one's settings: hand the server over to another member, or delete it there, and then delete the account. Your profile picture is deleted with your account.",
          "The encrypted messages you sent stay in the conversations and servers they were sent in, readable to the people there on their devices only and without any link to you, and show as Deleted user. Our ciphertext of them is deleted as said under How long we keep the data. We cannot delete a single message of yours, since we cannot read which one it is, and after that nobody can delete them one by one. We tell you here what article 11 of the GDPR allows us to say: we cannot identify one message as yours. If you want any of them gone, delete it first; the ciphertext of a deleted message goes like that of any other.",
          "The entries in a server's moderation log that name you stay there with no link to you, as Deleted user. They hold the action and the reason and no message text.",
          "Your blocks go with the account. The reports you made stay in the queue where they were made, with no link to you, and their evidence goes 90 days after each report was made.",
          "A conversation whose two people are both gone is deleted with its messages.",
        ],
        "The same Clerk account serves Volonto, Dial-In and Drone Delights, so deleting the shared sign-in signs you out of all of them. If you delete only your data on TheCord, the sign-in stays and we end the session you are in. Neither choice removes what those services store.",
        "Deleting your account from the account menu removes only the sign-in. What the sites have stored stays, so delete it on each site first, or write to [contact@konradsystems.se](mail).",
      ],
    },
    "Your rights": {
      title: "Your rights",
      blocks: [
        [
          "**Access (article 15) and portability (article 20):** export your data under Settings, or write to us. What we hold is what this policy lists. The export does not contain the content of your encrypted messages: we hold it only encrypted and cannot read it; you read and copy it on your devices. The export does not hold everything we have about you; for the rest, write to us.",
          item(rightsList, 1, "**Rectification"),
          "**Erasure (article 17):** delete the account under Settings, or single messages in the app. We cannot find one message on request, as we cannot read which it is, and article 11 of the GDPR then lets us decline a request about one particular message. If you give us a way to find it, such as the server and the time, we look into it. The person who wrote it can delete it for everyone in the conversation, and its ciphertext goes like that of any other message. For a message that remains after the writer deleted the account, there is nobody who can delete it one by one.",
          item(rightsList, 3, "**Restriction"),
          item(rightsList, 4, "**Objection"),
          item(rightsList, 5, "**Withdrawing consent"),
        ],
        rightsBase[1],
      ],
    },
    "Clerk and shared responsibility": {
      title: "Clerk and shared responsibility",
      blocks: [
        "Clerk (USA) handles sign-in for us as a processor, under a data processing agreement. The responsibility is shared:",
        [
          "**Clerk holds the sign-in:** email address, name, Google sign-in and your sessions. TheCord's own second step is not at Clerk.",
          "**We hold the app data:** servers, memberships and ciphertext, and the link to your person at Clerk: Clerk's id, which we store with the email address and name we copied when your account was created.",
          "**When you delete the shared sign-in too** we delete you at Clerk. If you delete only your data on TheCord, Clerk keeps your sign-in. More about how Clerk handles data is in [Clerk's privacy policy](clerk).",
        ],
        "When you sign in with Google, Google learns that you are signing in to our sign-in service and passes your name and email address to Clerk. Google handles that under its own privacy policy.",
        "Clerk loads on the sign-in page, on the invite page and while you are signed in, and not on the pages you only read. The chat itself runs on an address with no Clerk script (see Cookies and browser storage). Your browser contacts Clerk's hosts `clerk.konradsystems.se`, `cdn.protect.clerk.com` and `*.client.protect.clerk.com` (sign-in and protection against abuse), and while you are signed in also `img.clerk.com` (your profile picture). Clerk therefore receives your IP address and technical signals from your browser on those pages. Clerk sees that you sign in, and never a message. The legal basis for the protection against abuse is legitimate interest, article 6.1(f): keeping the sign-in safe from automated attacks. You can object, see Your rights.",
        "Clerk is in the USA. According to Clerk, the transfer rests on the EU-US Data Privacy Framework, to which it is certified, and on the EU standard contractual clauses in its data processing agreement. If the Framework stops being valid, the clauses remain. You can get a copy of the clauses by writing to [contact@konradsystems.se](mail).",
        "A Clerk account that is deleted and made again with the same email address is a new account in TheCord. It is never linked to the old one, and what the old devices held does not follow it.",
      ],
    },
    "Hosting and logs": {
      title: "Hosting and logs",
      blocks: [
        "We run TheCord on a server in Germany (Nuremberg) at Hetzner Online GmbH, which is a processor under a data processing agreement. Konrad Dahl administers the server. Servers, memberships and ciphertext sit in the database there and are not sent to any other service.",
        "As web services usually do, our web server logs every request except those to an invite link: time, the IP address with its last part cut off (an IPv4 address keeps its first three numbers, an IPv6 address its first three groups), the host name asked for, method, the address of the page without its query string, status code, size and response time. No headers, cookies or content are logged. The log is used to detect and investigate abuse and attacks, and it is deleted after at most 24 hours.",
        "The domain's name records, which tell a device which address the service has, are held by Cloudflare, Inc. (USA), which is our processor for that under its data processing agreement. Requests from your device to TheCord itself do not pass through Cloudflare: they go straight to our server in Germany, so no message passes through it. The one exception is signing in: the sign-in address that your device contacts (clerk.konradsystems.se) is run by Clerk behind Cloudflare's network, so Cloudflare carries that traffic as a part of Clerk's service. Its name servers see the name that was asked for and the address of the resolver that asked, and a resolver may pass on a shortened form of your own address. According to Cloudflare, the transfer to the USA rests on the EU-US Data Privacy Framework, to which it is certified, and on the EU standard contractual clauses. You can get a copy of the clauses by writing to [contact@konradsystems.se](mail).",
        "Mail you send to [contact@konradsystems.se](mail) is received by Cloudflare's mail routing (USA) and delivered to a Google mailbox (USA), which Google runs under its own privacy policy. Google and Cloudflare are certified under the EU-US Data Privacy Framework.",
        "The server is backed up: the database every night, and the whole server every day at Hetzner. How long the log and the copies are kept is stated under How long we keep the data.",
      ],
    },
    "Cookies and browser storage": {
      title: "Cookies and browser storage",
      blocks: [
        ...sectionOf(base.privacy, "Cookies and browser storage").blocks,
      ],
    },
    Changes: {
      title: "Changes",
      blocks: [
        ...sectionOf(base.privacy, "Changes").blocks,
        "29 December 2026: we corrected this policy to match what the app does. If you lose every device, your message history is gone, even if you have your recovery key. The data export does not contain your encrypted messages, and no button saves them to a file yet. The app cannot yet send us a signed copy of an encrypted message. We also added facts that were missing about notifications to a closed browser, cookies, files, old direct messages, mail to us and requests from authorities.",
        "30 December 2026: calls are now end-to-end encrypted, and this policy says so. It also says what the server still sees of a call, and that every member of a server has the keys to the calls held there.",
      ],
    },
  },
  after: {
    "Who sees what": [
      {
        title: "What encryption protects, and what it does not",
        blocks: [
          "TheCord is end-to-end encrypted. Text messages, replies, edits, reactions, deletions, files and the sound of calls are encrypted on your device before they leave it, with keys from MLS (RFC 9420, in a library that runs in your browser). The keys live on the devices of the people in a conversation. We hold no master key, and nobody, Konrad Dahl included, can read a message, open a file or listen to a call from the server or its backups. A call has the keys of the whole server it is held in, not of the people in the call alone (see Voice and LiveKit).",
          [
            "**Lost devices, lost history.** If you lose every device, your message history is gone and we cannot bring it back, even if you still have your recovery key. The key restores your identity, so the people you talk to keep trusting you; it does not restore messages. You confirm that when you set up your first device.",
            "**No earlier history for new members.** A person who joins sees only what is sent from then on. A device you add later also starts empty; for direct messages you can ask it to fetch your history from a device of yours that has it, and only you can approve that, on that device.",
            "**No hidden access.** Owners, moderators and we have no extra way to read. They act on what people report to them.",
            "**The old messages are not all gone yet.** Messages and files that had been stored readably before encryption was switched on stay readable to us until they are purged: the owner of a server switches it to encrypted and then purges it, and the purge deletes them. Nothing new is stored that way. The database and the disk can keep traces of what was purged until the space is reused, and the copies made before a purge hold the old messages until they run out, within 14 days. Direct messages have no purge: an old readable one stays until both accounts are gone. Write to us if you want one of yours removed.",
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
            "**Names and pictures:** your name, the names and descriptions of servers and channels, channel topics, which channels are private and who may read them, profile pictures and server icons. They are not encrypted.",
            "**Presence and typing:** whether you are online, idle or typing, while you are connected. Only in memory.",
            "**Read markers:** in a server, how far you have read in each channel.",
            "**Timing and size:** that an encrypted message or file of some size arrived in some group at some time, that your devices fetched it, and how far each of them has come. The request comes from your signed-in account, so the server sees who sends at the moment it happens, even though it does not keep the sender with the message. For a file it keeps the account that uploaded it.",
            "**Calls:** who is in which voice room and when, who has muted themselves or turned the sound off, and the size and timing of the packets that carry the sound. Not what is said.",
            "**Devices and key changes:** how many devices you have, when you add or remove one, and when your key log changes.",
            "**Reports:** what a report holds, as described under What we store.",
            "**IP addresses:** the web server's log sees them, and so does the voice server for a call.",
            "**Database log:** each statement that the app or the operator sends to the database is written to a log, with the database account and the program that sent it, and without the values the app passes along with a statement. A value typed by hand into a statement is written as typed. The log is deleted automatically: every day, log files older than 31 days are removed.",
          ],
          "A database dump or a backup holds this and ciphertext, and no message text, no file and no key to either.",
        ],
      },
    ],
    "Security email and Brevo": [
      {
        title: "Voice and LiveKit",
        blocks: [
          "Voice runs through LiveKit, a media server that we run ourselves on the same server at Hetzner as the app, with its relay for people on mobile data or behind a home router. It is software we operate, not another company that receives your data. It sees the IP address of everyone in a room, which room they are in and when, whether their microphone is on, which of their devices they are on, and the size and timing of the packets that carry the sound. It cannot hear the call. The sound is encrypted on your device and opened on the devices of the others, and neither this server nor we have the keys. The keys belong to the server the call is held in, so the device of every member of that server could open the sound of a call there if it got hold of the packets, also when that member has not joined the call. The app stores which voice room you are in and whether you have muted yourself or turned the sound off while you are in it, a moderator's mute until it is lifted, and nothing of the sound.",
        ],
      },
    ],
  },
});

const guidelineList = listAt(sectionOf(base.guidelines, "What is not allowed").blocks, 1);
const ownerList = listAt(sectionOf(base.guidelines, "What owners and moderators do").blocks, 1);

const removalBase = sectionOf(base.terms, "Content we may remove, and how we decide").blocks as string[];

export const terms: LegalDoc = derive(base.terms, {
  applies: APPLIES,
  description: "The terms for using TheCord: your account and keys, content and conduct, what we can and cannot do because it is encrypted, and what we are responsible for.",
  replace: {
    "Account and sign-in": {
      title: "Account and sign-in",
      blocks: [
        ...sectionOf(base.terms, "Account and sign-in").blocks.slice(0, 2),
        "TheCord is end-to-end encrypted: your devices hold the keys to your conversations, and we hold none. You are responsible for your devices and for your recovery key. If you lose every device, your history is lost and we cannot restore it, even with the recovery key.",
        ...sectionOf(base.terms, "Account and sign-in").blocks.slice(2),
      ],
    },
    "Conduct and moderation": {
      title: "Conduct and moderation",
      blocks: [
        "You may not post illegal content, threaten or harass other people, send spam or try to get into accounts, servers or systems that are not yours. The [community guidelines](guidelines) are part of these terms and say more about what is not allowed.",
        "Servers are moderated by their owners and moderators. They can remove, ban and time out members according to their role, approve who joins, and the owner can delete the server. They cannot read what is not theirs: a conversation is readable only to the people in it. They act on what people report to them and on what they see themselves as members. Someone who breaks the terms can be removed or banned from a server, and we can suspend or delete accounts that abuse the service.",
        "Because we cannot read the conversations, we act on what people report or tell us and on what we can see, such as names and pictures. What we can do is remove a person from a server, suspend or delete an account and delete a server. We cannot remove a single message from the devices of the people who have it. We can remove the person, the account or the server the message belongs to, which stops it from being sent on to anyone else. We cannot reach a copy that is already on someone's device.",
      ],
    },
    "Content we may remove, and how we decide": {
      title: "Content we may remove, and how we decide",
      blocks: [
        removalBase[0],
        "**Who decides.** In a server, its owners and moderators decide, according to their roles, and the person who runs TheCord decides for the whole service. Messages, files and calls are end-to-end encrypted, and we can neither read nor hear them. We can see names, descriptions, topics, pictures and who is a member of what. Because we cannot read the conversations, we act on what people report or tell us and on what we can see, such as names and pictures.",
        `${removalBase[2]} We cannot remove a single message from the devices of the people who have it. We can remove the person, the account or the server the message belongs to, which stops it from being sent on to anyone else. We cannot reach a copy that is already on someone's device.`,
        removalBase[3],
      ],
    },
    "Your content": {
      title: "Your content",
      blocks: [
        "What you write is yours. Because it is encrypted on your device, we cannot read it, and you give us no right to. You give us the right we need to store it as ciphertext and pass it to the members of the conversation where you wrote it, so that they can read it on their devices. You are responsible for being allowed to post what you write. The right lasts as long as the ciphertext exists. If you delete a message it ends for that message. If you delete your account, your messages stay without any link to you, and the right applies to them until the conversation or the server is deleted.",
        "When you report, you let us read what you put in the report and keep it with the report, as the [privacy policy](privacy) describes. A report of a message we can still read also keeps a copy of its text. When someone reports you, what they tell or quote to us may include what you wrote, and we read it for the report.",
      ],
    },
    "Removal and ending your account": {
      title: "Removal and ending your account",
      blocks: [
        "You can end your use at any time by deleting your account under Settings. What then happens to your data is described in the [privacy policy](privacy). Owners and moderators can remove members from their servers and ban or time out members, and we can delete servers and accounts that break these terms. If you disagree with a decision, see Content we may remove, and how we decide.",
      ],
    },
    "The service as it is": {
      title: "The service as it is",
      blocks: [
        "TheCord is a personal project and is provided as it is, with no guarantee that it is always available, free of faults or fit for a particular purpose. We can change or end it, and data can be lost. If you lose every device, your history is lost and we cannot restore it, even with the recovery key. Keep your own copy of anything that matters to you; there is no export of encrypted messages to a file yet.",
      ],
    },
    Changes: {
      title: "Changes",
      blocks: [
        ...sectionOf(base.terms, "Changes").blocks,
        "29 December 2026: we corrected these terms to match what the app does. If you lose every device, your history is lost, even if you have the recovery key. There is no export of encrypted messages to a file yet, and a report does not yet carry a signed copy of the message. The community guidelines, which are part of these terms, now say how we act on a report without one.",
        "30 December 2026: these terms now say that calls are end-to-end encrypted, as messages and files are. Nothing you agreed to has changed, so nobody is asked to accept them again.",
      ],
    },
  },
});

export const guidelines: LegalDoc = derive(base.guidelines, {
  applies: APPLIES,
  description: "What is not allowed on TheCord, what server owners and moderators do, and what happens when the rules are broken, in a service where we cannot read the conversations.",
  replace: {
    "What is not allowed": {
      title: "What is not allowed",
      blocks: [
        blockAt(sectionOf(base.guidelines, "What is not allowed").blocks, 0, "None of this is allowed"),
        [
          item(guidelineList, 0, "**Illegal content:**"),
          item(guidelineList, 1, "**Threats and harassment:**"),
          item(guidelineList, 2, "**Hate:**"),
          "**Sexual content involving minors:** any such content, in any form. We cannot see inside an encrypted conversation to remove it, so we act on reports and notices. We weigh them with what else we know, and when we conclude that the content is there we remove the account and the server it belongs to and can report it to the police.",
          item(guidelineList, 4, "**Spam and scams:**"),
          item(guidelineList, 5, "**Doxxing:**"),
          item(guidelineList, 6, "**Impersonation:**"),
          item(guidelineList, 7, "**Attacks on accounts and servers:**"),
        ],
      ],
    },
    "What owners and moderators do": {
      title: "What owners and moderators do",
      blocks: [
        "Servers are moderated by their owners and moderators, as the [terms](terms) say. An owner can remove, ban and time out members, approve who joins, and delete the server. A moderator can do the same to guests. They read only what they are members of, like everyone else: no role has a way to read what is not theirs. We expect them to:",
        [
          "act on content that breaks these guidelines by removing the person who posted it from the server, and report it to us when it is illegal",
          item(ownerList, 1, "apply the rules"),
          "give a true reason when they ban or time out someone, which the person reads; every reason is kept in the server's moderation log",
          item(ownerList, 3, "give the moderator role"),
          item(ownerList, 4, "send what they cannot"),
        ],
        "An owner answers for the server. If breaches are allowed to stand in a server, we can delete the server, as the terms allow.",
      ],
    },
    "What happens when the rules are broken": {
      title: "What happens when the rules are broken",
      blocks: [
        "Owners and moderators can remove, ban or time out the person in their server. We can suspend or delete the account of someone who abuses the service, and delete servers that break the terms. Neither they nor we can delete one message from the devices of the people who have it.",
        blockAt(sectionOf(base.guidelines, "What happens when the rules are broken").blocks, 1, "How firmly we act"),
        blockAt(sectionOf(base.guidelines, "What happens when the rules are broken").blocks, 2, "If you think a decision"),
      ],
    },
    "See something that breaks the rules": {
      title: "See something that breaks the rules",
      blocks: [
        "Report it from the app: press the three dots on the member, in the member list or in the bar of the conversation, pick a reason and say in your line what happened. You can also write to [contact@konradsystems.se](mail) and quote the message. The app cannot yet send us a signed copy of an encrypted message. Read what a report sends, and for how long we keep it, on the page [Report a problem](report). Content you think is illegal can also be reported on [Notice and action](notice).",
      ],
    },
  },
});

const reportBase = (title: string) => sectionOf(base.report, title);

export const report: LegalDoc = derive(base.report, {
  applies: APPLIES,
  description: "How to report abuse, illegal content or a security problem on TheCord, what a report sends us, how long we keep it, and what we do with it.",
  replace: {
    "Report abuse or illegal content": {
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
    "Report inside TheCord": {
      title: "Report inside TheCord",
      blocks: [
        "You can report a person without leaving the app. Press the three dots on a member in the member list or in the bar of a conversation. A single encrypted message cannot be reported from the app: report the person who wrote it, and say in your line what was written, where and when.",
        [
          "**What it sends.** A report of a person sends us who you report, the server if you report from one, your reason and your line. It takes nothing from the conversation by itself. A report made with the flag also names the message, and we keep a copy of its text.",
          "**Who reads it.** A report of a message or a member in a server goes to the owner and the moderators of that server, on a page of their own. They see who reported, the reason, your line and, for a flagged message, its text. A report of a direct message, or of a person you met only in a conversation, goes to the person who runs TheCord, and to nobody else.",
          "**The person you report** is not shown your report and is not told who made it. If an owner or a moderator bans or times out the person, the person reads the reason. A report about a moderator or an owner is not shown to that person.",
        ],
        "Writing to us is still the way when the content is illegal, when it involves threats or minors, when the moderators do not act, or when the owner is the problem.",
      ],
    },
    "Report a direct message": {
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
        blockAt(reportBase("Report a direct message").blocks, 3, "You can also stop the messages yourself."),
      ],
    },
    "What we do with a report": {
      title: "What we do with a report",
      blocks: [
        "We read every report, look at the person and the server it points to and at any message text it holds, and decide what to do under the [terms](terms) and the [guidelines](guidelines): remove a member from a server, suspend or delete an account, or delete a server. We may write back to ask for more details. We cannot delete the one message from the devices that hold it.",
        "TheCord is run by one person, so we cannot promise how fast we answer.",
      ],
    },
  },
  after: {
    "What we do with a report": [
      {
        title: "How long we keep a report",
        blocks: [
          [
            "**The report itself** (who reported, who was reported, the reason, your line, the time, who handled it and, for a flagged message, the copy of its text) is kept as long as the server exists; a report outside any server until the person who runs TheCord has handled it and removes it. The copy of the text is deleted earlier if the server's old messages are purged.",
          ],
          "Where the law requires us to keep or hand over something longer, we do what it requires. Questions about a report go to [contact@konradsystems.se](mail).",
        ],
      },
    ],
  },
});

export const notice: LegalDoc = {
  ...base.notice,
  applies: APPLIES,
  description: "How to tell us about illegal content on TheCord, what a notice should hold, what we can and cannot do in an encrypted service, and how to disagree.",
  sections: base.notice.sections.map((section) =>
    section.title === "What we can see"
      ? {
          title: "What we can see",
          blocks: [
            "Messages, files and calls are end-to-end encrypted, and we can neither read nor hear them. We can see names, descriptions, topics, pictures and who is a member of what. We cannot read the conversations, so we cannot check a description or a screenshot against the message itself. Send it anyway: say who, where and when. We weigh it together with what else we know.",
            CHILD_ABUSE_WARNING,
            "What we can then do is remove a person from a server, suspend or delete an account, or delete a server. We cannot delete the one message from the devices that hold it. We can remove the person, the account or the server the message belongs to, which stops it from being sent on to anyone else. We cannot reach a copy that is already on someone's device.",
          ],
        }
      : section.title === "Who to tell"
        ? {
            title: "Who to tell",
            blocks: [
              blockAt(section.blocks, 0, "Write to"),
              "For an ordinary rule break in a server, its owner or moderators can often act fastest, and you can report a person inside the app, as [Report a problem](report) describes. This page is for content you think is illegal.",
            ],
          }
        : section,
  ),
};
