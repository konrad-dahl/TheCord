# Changelog

All notable changes to TheCord are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

How each part works is in [the architecture](docs/architecture.md), its rules and limits in [the engineering notes](docs/engineering.md), and what it stores in [privacy and data](docs/privacy-and-data.md). This list only says what changed. Everything about end-to-end encryption sits behind `E2EE_ENABLED`, and without it there are no messages.

### Security

- All files together may take 2 GB, and one server's 1 GB (it was 5 GB). Anybody can sign up, and the limits for a person and a server did not keep strangers from filling the disk between them. When the room is full no file is taken from anybody, the page says so, and messages go on.
- At most 10 mails a day about a person's sign-in go to them, and 100 to everybody together, so nobody can use up the day's mail by signing in over and over. Part of both numbers is kept for changes to the second step and the passkeys. What is not mailed is still in the person's security log.
- An old device that the server still lists, from before its person started over with a new identity, no longer keeps that person's present devices out of a server or a conversation.
- Somebody who was let into a server with a broken key package, one whose key is too short, could stop the encryption in the browser of the owner or moderator who let them in, again after every reload, until the approval was taken back. It showed no text to anybody. Such a device is now refused, and everybody else gets in, the same person's other devices included. The fault was in a library under the encryption (RUSTSEC-2026-0331), found when I checked the module's libraries for known holes; [what the check found](docs/decisions/e2ee-library.md#known-holes-in-the-crates).
- The privacy policy and the page on what the server sees now say that your device tells the server who you mention or reply to in a channel, so that the person can be notified. The page listed both as hidden. The server does not store it.
- The box you tick when your recovery key is made says that losing every device loses your message history even if you still have the key. Before, it could be read as if the key kept the messages, which the warning above it and the policy never said.
- Whoever runs TheCord can suspend an account that breaks the terms, for a number of days or until it is lifted, and lift it again. The terms said so before there was a way. A suspended person is refused everywhere, on every device: their open connections and a call end within half a minute and no alert is sent to their browser. They read the reason and where to object, and can still download their data and delete it. Everything in the account is left as it is, and servers they own go on for the others. Deleting the account and signing in again does not end a suspension: a keyed hash of the Clerk id is kept until it does, 12 months at most for one with no end. Each suspension is kept in a log and in the person's own security log ([the manual](docs/suspending-an-account.md)). The privacy policy says what is stored.
- One person can store at most 256 MB of encrypted messages and group changes in a day, and nothing new is taken while the database is at 5 GB or the disk has less than 5 GB free. The floor for uploaded files is raised from 2 GB to the same. Removing somebody from a group works all the same. A message that is refused for this says why in the list, and its text is kept.
- A report about the owner of a server also reaches the person who runs TheCord, who gets a mail that one waits, with no names in it. Before, a report about a server's only owner was read by nobody.
- The privacy policy says that the names of a server and its channels are encrypted by the owner's device, and that until then the server can read them. Before, it said that they never were. It also says when a file that was uploaded and never sent is removed.
- Signing in from an invite no longer hands the invite link to the sign-in service. The part after the `#` waits in your own tab and is put back when you return.
- The server can no longer store a readable message or file. The routes, the screens and the server-side search that did are gone from the code, and with them the switch and the deletion an owner made by hand for a server with older messages. Those messages were deleted by 25 December 2026, and the last backup that holds any runs out on 8 January 2027 ([the record](docs/security/legacy-purge.md)).
- A file on a message is served only as ciphertext to save, never drawn from its address, and the server stores no name or type for it.
- An owner or a moderator now lets each person into a server's encrypted group with one press, on their own device, for the identity shown on the screen, which the two can compare. Before, the server's word that somebody was a member was enough. The decision is signed and counts in that one group. The device of an owner or a moderator who let the decider in carries it out as well. A moderator's device only found the owner there, so it asks its person once to compare the owner's digits and confirm them; until then the moderator is asked about each person. An approval stops counting when whoever gave it is an owner or a moderator no more, has left the group, or has a new identity. A member's further device needs no press where the member was let in, for as long as they are in the group. Whoever has no device left in it needs a new one: somebody who left, was removed or was banned, and somebody who restored their identity on a new device after their only one was taken out. Everybody who is in stays in with this update. A browser that has not taken this version still goes by the server's word ([what a hostile server can still do](docs/security/threat-model.md#what-a-hostile-server-can-still-do-with-the-published-code)).
- After a restart of the encryption nobody comes along by themselves. Whoever sets up the new group is shown the people their device knows from the old one, with their identities, and lets in each of them, after comparing the digits as with anybody new.
- What a device knows of a server stays, whatever the server says: that the group is gone, or a member list that leaves people out, no longer makes somebody the server put there pass for a member. The same holds for an owner who is still alone in their server, and for a server made in this browser. Nobody new is let into a group that holds somebody the device does not know.
- Adding a device: the code on the new device's screen is random, is never sent, and is needed to answer as well as to ask. Before, a server could answer in the place of the person's own device and hand the new one an identity of its making. Both devices have to have taken this version.
- Accepting a contact's new security key, and marking one as compared, count for the key whose number was on the screen. A server that changed the key once more in between had the unseen one accepted.
- The digits of somebody who asks to join are remembered from the first look. If they change before you decide, the page says so.
- An approval that an owner or a moderator gave on one device no longer outlives the person's removal when that device never learnt whose device had come and gone.
- An id from the server that is also the name of something every JavaScript object has, such as `__proto__`, finds nothing in what a device keeps and changes nothing in the page.
- The threat model says that a server listed under a new address is a new one to every device, the one it was made on included.
- An approval is checked again at every try to carry it out. Somebody who was removed in the same moment, or just before by a removal the server showed late, could be added at the second try.
- A device that a person has only put on their own list, and that is somebody else's, no longer keeps that person in a server's group after they were removed.
- Signed approvals count only in the very group they were made in, and not in one that was made later under its id.
- When you remove a device of your own and the server does not let that through, this device sends nothing more in front of it, in conversations and in servers where you are an owner or a moderator, and says so. In a server where you are a guest it goes on, and says in how many chats the device can still read.
- The settings of a server are shown only for the server in the address. A server could show one server's name there and have a person let into another.
- Where you can say that an identity is good, the page says to compare the twenty digits first. The button that said "I know this identity" says "I have compared the digits".
- Removing or banning somebody takes back an approval that had not been carried out yet, and the device of whoever pressed takes the person's devices out of the group itself, when it is in the group. While that has not gone through, it sends nothing more there, keeps its microphone closed in calls, tries again and says so. Where the person had no device in the group, approvals that another owner or moderator gave and nobody has carried out yet need a new press.
- A removal holds in the moments around it. A message that is on its way while the group changes is not sealed again for somebody you removed, or for a device of yours you revoked. A call closes its microphone or changes key when you remove somebody, or a device of your own, also in another tab and when the server says nothing. A removal that has not gone through follows into a group that takes the old one's place, and one you press while the page is still opening is carried out when it is open. It ends when you let the person in again, on any device of yours. While the server fails to show whether another device had carried it out already, yours holds its messages back and takes nobody out.
- Refusing somebody who asks to join also takes back an approval that an earlier press, which seemed to fail, had left on the device or on its way to the others, and takes the person out if it had brought them in. The same approval is taken back when the server refuses a later press.
- When you remove a device of your own, the one you did it from takes no word in your name about who may come in until the removed one is out of the group.
- Accepting a contact's new security key in a direct conversation, without comparing, no longer makes that identity a known one in your servers.
- A device that somebody planted in a group and had already revoked keeps the microphone closed after that person was removed.
- When the server names another person on an open page, the page starts over with that person's device. It could show one person's group as another's.
- A device adds nobody to a group until an owner or a moderator has signed, in the group, for which server it is. A group that was made for a direct conversation is never taken for a server's, and a server's never for a conversation.
- When the server names another group as a server's, after a restart or at any other time, a device that knew the one before sends nothing there and keeps the microphone closed in a call while the group holds somebody the device has not met, or a device that its person's signed list does not name now. The room says which of the two it is.
- A device that was revoked is not taken for a good one in another group, a direct conversation's included, because it was good once.
- Every member can see who can really read a server's messages, from the encryption keys on their own device, under the member list, and is told when that list and the server's differ.
- The question before a device is removed says what to do if it was stolen: start over with a new identity, since the identity key stays on it.
- Calls are end-to-end encrypted, always. The sound is locked on the speaker's device with keys from the server's encrypted group, and our voice server passes on packets it cannot open. The client makes no other kind of call whatever the server tells it, the server lets nobody join without the encryption, and the room shows that the call is encrypted. Every member of a server has the keys to its calls, joined or not ([how it works, and its limits](docs/architecture.md#encrypted-calls)). Calls that run when this version starts end, and are joined again from a page that has been reloaded and has taken the update.
- Every packet of sound in a call has the same size, so that its size does not show who is speaking.
- When somebody is removed from a server, a call there goes over to a new key at once, and a device that has no new key within two seconds closes its microphone and says why.
- A person in a call is told, wherever in the app they are reading, when somebody is connected without being on the list of the call.
- A browser can only be subscribed to push alerts at the push service of Google, Mozilla, Apple or Microsoft. Any public https host was accepted before, so a person could choose where the server sent a request.
- Adding a passkey or an authenticator app to an account that already has a second step asks for one shown in the last ten minutes, as removing a passkey does.
- The chat no longer lets the server decide whether it encrypts. An answer that called a chat unencrypted made the published, unchanged client send readable messages, in channels and in direct conversations, and nobody was told. It now always encrypts, holds no code that sends a readable message, and stops with a clear sentence when the server says otherwise.
- The same for a server whose encrypted name a device has opened: a readable name in its place stops the composer, and no name is sent. Where a name is readable to TheCord, the form says so.
- A direct conversation stays with the person and the group it was first opened with, and nothing is sent to a group that holds a device of anybody else.
- A readable message or reaction put on the live stream of an encrypted server is not drawn, and raises no alert.
- `TWO_FACTOR_KEY` can be changed without signing anybody out or breaking their authenticator app, by listing the old value in `TWO_FACTOR_KEY_PREVIOUS` ([how](docs/engineering.md#changing-the-application-key)).
- A member can no longer stop a server's encrypted group with a commit of their own making. In a server's or a private channel's group only the owner and the moderators commit; anyone else only takes out somebody who no longer belongs. A member's new device now waits for an owner's or a moderator's device to let it in, unless none of them has one in the group. Direct conversations are unchanged.
- A person has at most five devices, down from ten, and registers at most five in a day. Whoever has more keeps them and can remove them.
- A second device is added to a group only while a seat is left for every member who has none there.
- A member's stolen or removed device leaves a server's group when an owner or a moderator next has a page open, no longer at any member's next message.

### Fixed

- Somebody who is no longer in a call goes off its list within a minute and a half, also when the voice server was restarted or cut off and could not say that they had left. Before, they stood there until they joined a call again. Whoever is still in the call or on their way in keeps their place.
- A device that loses its connection no longer takes a call from the person's other device when it tries again, or ends it when it gives up. It follows a move it did not hear of, and says it when the person was timed out meanwhile. It stays out when the person has left on another device, and somebody who was muted comes back muted.
- A call is tried again at once when the network is back or the page is looked at again, and not when a timer that stood still runs out.
- A call that has been gone for more than two minutes does not come back by itself. A laptop that slept opened its microphone in the call again when the lid was lifted; now the person is told that the connection was lost and presses join.
- Somebody who was kicked or banned, or whose channel was removed, while their connection was away is told so at once, in the server's words. Before, the call was tried again until it was reported as lost.
- A call comes back by itself when the voice server has been away for a minute. Before, the first try that failed ended the others, and the person was out of the call without a word.
- Somebody who was taken out of a call while their own connection was down is told that the call was lost. Before, the page could go on saying that it was joining.
- On a phone the whole safety number card is in view at once, its code large enough to scan, and the messages stand under it where the screen is tall enough.
- The picture in an empty conversation keeps its shape when the safety number is open above it.
- On the Swedish page about how the chat's code is checked, the line about the last check from outside starts with a capital letter.
- The buttons on a very short message are no longer squeezed into the width of its bubble, and the one that deletes is a bin. A row in a channel's menu that cannot be used looks faded; before, it looked chosen.
- A new device of yours that asks to be added is announced on the device you already use, on a server's page and on the closed Encryption block under Messages. Before, you saw it only after opening that block.
- A new device that slept or was closed while its code was typed on another device finds the answer when it is opened again. Before, it went on waiting until a new code was asked for.
- Somebody who was let into a server while their page slept is led there when they come back to it, and a new device that asked while the connection of your other one was gone is announced there when it returns. Before, both showed only after the page was loaded again.
- A new device of an owner or a moderator, or of somebody they have let in, comes into a server while they have any page of the chat open, also when it asked before the page was opened. Before, it waited until they opened that very server.
- An owner whose device waits outside their own server is told what opens it, and is led to restarting the encryption if nobody can. Before, they were told to wait for an owner.
- An owner who lost every device that could open the names of their server can give the server and its channels new ones, and a line over the messages says so. Before, no name in that server could be changed again.
- An empty channel says that a device shows what was written after it was added. Before, a device that had just come into a busy channel read that nobody had written anything.
- The dialogs for creating and joining a server keep the keyboard and a screen reader inside them while they are open, and closing one puts you back on the button that opened it.
- Text follows the size you have set in your browser. Before, the pages kept a fixed size of their own and only zooming helped.
- The guidelines say exactly what a moderator can do. The sentence could be read as if a moderator could delete a server, which only its owner can.
- The start page and the sign-in page say that you can join with an email address as well as a Google account. The button named only Google, although the box behind it always took both. The privacy policy and the terms say so too, and that Clerk keeps the password of somebody who signs in with one.
- The security log and the mail about a change to your security tell you to change the password you sign in with, whichever it is. They named only the Google account's, which did not help somebody who joined with an email address.
- An owner can add or rename a channel right after making a server. For a moment the page did not know yet that the names had been encrypted, so it sent a readable one and showed the code of the refusal. It now waits for the encryption, and the readable name is not sent.
- Somebody who just made a server or a channel can write at once. What the device sends by itself for a new server counted towards the same limit, so their second message could be refused as sent too fast. There is room for both now, and a message that still comes too fast waits a moment and goes by itself. An error in the chat shows a reason or nothing, and no longer an address of the code.
- Whoever deletes their account lands on the start page, signed out. For up to a minute they got a page that said a server error had occurred, although the account was gone.
- Somebody who opens the chat from a link and sets up their second step on the way has an hour for it. After ten minutes the last step was refused.
- A direct message that a block refused is dropped by the device that wrote it, as the screen said. Before, it waited there: the conversation could not be read any more, and the message went out if the block was taken away.
- A direct conversation can be read again after the two people stopped sharing a server. The page said it could be, and showed nothing but grey lines.
- Whoever opens an invite to a server sees the server's name again. The name is encrypted, and the link had not been carrying the key to it, so the page showed a row of letters and digits: the server's internal id. The key is now in the link, after the `#`, which a browser never sends. The first link of a new server gets it by itself, and a link without one says "Encrypted server"; where you copy it the page tells you when that is so. The name is there too when you open the link again while you wait to be let in.
- A whole invite link can be pasted in the field for joining a server, the key to the name included.
- Somebody who comes back to a call right after their connection was cut stays in it. Before, the late word that the old connection had ended could take them out of the new one, while the others still saw them in the room.
- The button that leaves a call can be read: its red words stand on the page's own background and no longer on amber. The ring round whoever speaks keeps clear of the name in the list of channels, and of the ring of the person on the next row.
- On a phone, somebody who opens the messages for the first time is taken to the recovery key. Before, the list of conversations lay over it.
- A new device that was slow to register after its approval is added to the conversations as soon as it is ready. Before, it could stay outside them until the messages were opened again on a device already in use.
- The sections of a server's settings and of the page on how the chat's code is checked have space between them. Before, their frames touched.
- An owner who makes the first invite link is no longer asked to replace one that does not exist, and the Swedish words in the field for the number of people are shown whole.
- On a phone the chat is as wide as the screen. Before, a conversation of short messages left an empty strip at its right edge.
- A choice for a server's notifications stays readable under the pointer, and the server's menu no longer keeps an amber fill after a tap on a phone.
- Somebody new in an encrypted server gets the key to its channel names also when it arrives while the page is reading the group. Before, the page could mark the key as read without taking it, and went on showing stand-in names.
- A device that was away reads on in a group where somebody added a device and revoked it at once. Before, it stopped until the next change in the group.
- A device that its person adds and removes again at once no longer stops the other members' devices from reading what is written in the server. One case is left: when the person was let in with that device alone and the message that says so never came, the others read on after the next change to the group.
- A browser that cannot make calls at all is told to use another one. It was told to check the connection.
- A tester who is taken off the list while the beta is closed can still download their data and delete it, from the settings address.
- The data export also holds your devices, the names of your passkeys, the addresses push alerts go to and the invites you made.
- The five starter pictures are no longer served or part of the signed build, four database indexes that repeated a unique key are gone, and a live event is written once however many connections it goes to.
- An edit of an encrypted message that is sent again no longer takes a newer edit back.
- An encrypted message shows the server's time, not the clock of the sender's device.
- A device is let into a new encrypted group even when many old welcomes it can no longer use are waiting.
- Deleting the shared sign-in removes the data here first and the sign-in last, so a failure never leaves data that no sign-in reaches. When only the sign-in is left, the page says so.
- `/api/health` answers down when the database does not answer.
- The chat client's hashed files and the other public files are no longer sent with `max-age=0`, `X-Powered-By` is no longer sent, and there is a robots file.
- Every page starts with a link that skips to its content, and a screen reader reads out a message that arrives in the open chat.
- Somebody removed from an encrypted group and let in again can read and write in it again: their device joins from the new welcome instead of keeping what it held.
- On a phone a message's toolbar no longer covers the message: it stands above it, or below it at the top of the list.
- Marking a channel read twice at the same moment no longer answers one of the two with a server error.
- The same for a direct conversation: two marks at the same moment both pass.
- Signing up for the opening announcement twice at the same moment no longer answers one of the two with a server error.
- A refused pin, or a link that could not be copied, is said beside the button that was pressed, not at the top of the message list.
- The reason a file was refused is shown in whole on a narrow screen.
- The menu that changes a member's role is named after the member for screen readers.
- A keyboard user can open a member's actions, the box for editing a message has a name, and a message, a file or a pin that fails is announced as an alert.
- The message list no longer scrolls smoothly to a new message when the system asks for less motion.
- The accessibility statement is more exact about the keyboard, focus marks, text sizes, the header and footer, and which parts of signing in are Clerk's.
- A deploy under way no longer makes the chat show that a version was refused.
- Signing a build again, on a commit that is tagged already, no longer fails.
- A request to join an encrypted group can be declined only by the owner or a moderator, or withdrawn by the person who made it. Any member with a device in the group could remove it before.
- The security email no longer names a place. It was read from request headers that anybody who sends a request can fill in with their own words.
- A report of a message whose author has since been kicked, banned or has left names that author.
- Downloading your data asks for the second step again when the last one is older than ten minutes, as deleting does.
- An encrypted group whose page closed before the device stored it is finished or replaced the next time its maker opens the server, instead of staying closed to everyone.

### Changed

- Email addresses are stored sealed, with a keyed hash to find an account by, so a copy of the database or its log shows none. The server itself still opens them, to send security mail and to show you your own. What describes another member no longer reads their address.
- The app signs in to the database with an account of its own, which can read and change rows and cannot touch the tables themselves, and what it does for a visitor is no longer written to the database log. Reads by hand still are. The privacy policy says so.
- TheCord has a new look. Every person and every server has a colour of its own, taken from the id and stored nowhere, and a message sits in a bubble in its author's colour. Names are no longer coloured by role: the member list shows who is online first, and says Owner or Moderator under the ones who are.
- A first direct conversation asks in one line whether the two want to compare a number, and shows the digits and the code when asked. Before, they filled a phone's screen and the messages lay behind them.
- The recovery key can be saved as a text file, made on the device, and the page says what the key is for.
- Settings lead to your devices, where one is added or a lost one removed. The download and the deletion on the terms page are folded under one line.
- The front page opens with what TheCord is, a private chat for your group, and an invite says why the group's name shows only after you have signed in.
- An owner who is alone in a new server is met by a button that opens the invite link. Before, the page only asked for a first message, and the link was behind the server's name. Setting up an authenticator app also says which ones are free to get.
- Whoever opens an invite without being signed in reads what TheCord is and that an account can be made right there. Before, the page only said to sign in.
- Whoever lets a person into a server reads first what to do: ask for the 20 digits and compare them. Before, the reason came first and the instruction last.
- The owner of a server made a moment ago can copy its invite link once the link shows the server's name. Before, a quick press copied one that called it "Encrypted server".
- A conversation says which day it is where a new one begins, and a message of one, two or three emoji is drawn large.
- What an owner or a moderator can do about a member, and blocking and reporting, open from one button on the member's row.
- The details of the signed build moved from a line over every chat page to a button in the header. A warning about a build still stands over the page.
- The page with the recovery key says first what to do, shows the key in its groups with the copy button beside it, and has the warning next to the tick it belongs to. The list of who can really read a server's messages is called "Who can read here", without a number.
- There is a light TheCord beside the dark one. It follows the device, or the choice made in Settings, which a cookie keeps in that browser.
- Times, counts and labels are in the page's own type, and the lines about keyboard shortcuts are gone from under the message box and from the search box. The shortcuts work as before.
- TheCord is open to everyone. The README, the start page and the privacy policy say so, and the sign-up for the opening message takes no new addresses. The start page says that you accept the terms after you have signed in, which is how it works.
- Owners and moderators see how many people wait to be let into a server, on the server list and on the server's page, and get to them with one press. The number follows by itself.
- Whoever was invited reads that an owner or a moderator lets them in, sets up their encryption with one press meanwhile, and is told when only the yes is left. The page then opens the server by itself. The texts that promised to let anybody with the link straight in are corrected.
- There is one set of legal texts, written out in full in `src/i18n/legal`, and the pages always show it, also in search results and link previews, whose descriptions still came from the texts of the unencrypted service. The older texts are gone, and with them the second version number of the terms: the version a person accepts is 2026-12-29, as before on an encrypted installation, so nobody is asked again there.
- A link to TheCord shows a picture of the chat and says that it is end-to-end encrypted, in the language of the page, wherever the link is shared.
- The start page and the About page say that messages and files are end-to-end encrypted, and link to what that covers.
- **For a deployment:** without `E2EE_ENABLED=true` there are no messages, direct messages or files, and the chat says that the encryption is switched off. The demo data holds no messages.
- The tables that held readable messages are dropped from the database, with the columns that pointed at them. The migration refuses to drop anything while one row is left in them.
- The data export holds no messages, reactions or mentions, since the server has none it can read, and lists a file by its size, time and place.
- The settings of a server say whether its names are sealed, and hold nothing to switch or delete.
- Who is speaking is worked out on each device in the call and told to nobody, so people who are not in a call no longer see who speaks in it.
- The privacy policy applies from 31 December 2026. It says that the readable messages from before the encryption are deleted, and when their last backup runs out.
- The page on how the chat's code is checked says how often the outside check really runs: the server asks GitHub for it twice an hour, a second computer looks every five minutes, and if the server stops asking, GitHub's own schedule starts it hours apart ([build verification](docs/build-verification.md#the-outside-check)).
- There are no calls in private channels, and no calls where the encryption is off.
- The texts no longer promise what the encrypted service does not have: private channels, a report button on an encrypted message, or published test vectors for the hybrid key agreement.
- The privacy policy of the encrypted service applies from 30 December 2026: it says that calls are end-to-end encrypted, and what the server still sees of them. Nobody is asked to accept the terms again.
- A server made on the encrypted service has its name and its channel's name sealed the first time its owner opens it, with nothing to press. So has an older server.
- The legal pages of the encrypted service apply from 29 December 2026, and every account is asked to accept the terms again. They now say that somebody under 18 needs a parent's or guardian's agreement, warn against sending pictures of child abuse, and are more exact about files, old direct messages, mail to the contact address and signing in with Google.
- A contribution now gives the maintainer the right to change it, sublicense it and distribute it under other terms, and the pull request template asks for that to be accepted ([contributing](CONTRIBUTING.md#contributions-and-licensing)).
- A release is built twice, signed and recorded in the public log before the server is asked to run it ([build verification](docs/build-verification.md)).
- Deleting says that the sign-in is shared with Volonto, Dial-In and Drone Delights, and offers two choices: delete your data on TheCord and keep the sign-in, or delete the sign-in too.
- A signed-in visitor who only reads has no account row; it is created when they start setting up the second step.
- Both deletions also remove the newsletter sign-up under the account's address.
- The privacy policy says that what is deleted can stay in backups for up to 14 days, not 7, and that deleting the account from the account menu removes only the sign-in.

### Removed

- The switch "Show blocked actions" in a server's member list, which showed the buttons a role lacks so that the server could be seen refusing them, with the panel that printed the requests. The server checks every action as before.

### Added

- Sound settings in a voice channel: which microphone to use, and switches for echo cancellation, noise suppression and automatic level. A change takes effect in the middle of a call and opens no muted microphone. The choice is kept in this browser only, and a microphone that is unplugged gives way to the browser's default, which the room says. The privacy policy names the stored key ([architecture](docs/architecture.md#voice)).
- The full licence texts and copyright notices of the JavaScript packages and the two typefaces, committed to the repository and listed on a licences page that the footer links to.
- A device checks who made a change to an encrypted group, and what the change really does, before it applies it. A change it refuses leaves the group where it was, and the server's owner is offered a restart ([design](docs/security/design.md)).
- End-to-end encrypted channel and direct messages, files, replies, reactions, edits and mentions, built on MLS, with search and unread worked out on the device ([design](docs/security/design.md)).
- Direct conversations take replies, reactions and files, as channels do. The server gets none of it readable: not a file's name or type, not an emoji, and not which message is answered. A quote disappears with the message it quotes.
- A device identity for every person, safety numbers, a recovery key that can be unlocked by passkey, adding a device through an old one, and the history handed to a new device on approval.
- Private channels as their own encrypted groups, in the server and the engine; the chat pages do not use them yet. No role reads a private channel by rank once encryption is on.
- Sealed server and channel names, under a key that only the members' devices hold and that is replaced when a member leaves ([how](docs/security/design.md#the-names-of-a-server-and-its-channels)).
- Reports of encrypted direct messages with verifiable evidence, content-free Web Push to a closed browser, and legal texts for the encrypted service with a notice-and-action page.
- A server's owner can restart a broken encrypted group: the old group is closed, a new one takes its place, history on a device stays, and the dialog says what is lost ([the rules](docs/architecture.md#restarting-a-broken-group)).
- A chat origin without third-party scripts, a signed and reproducible build recorded in a public log, a service worker that pins it, an outside check, a server stop when the files differ, and members' clients comparing builds ([build verification](docs/build-verification.md)).
- The public page `/kodkontroll` (`/en/code-check`), which says where the chat's code comes from and how to check it.
- The security pages under [docs/security](docs/security/README.md).
- The chat client and its data routes under `/api/chat`.
- Two-step sign-in for everyone with an authenticator app, backup codes or passkeys, and a fresh proof before destructive actions. A deploy needs `TWO_FACTOR_KEY`.
- A security log each person can read and export, with mail about changes to their sign-in.
- A closed beta switched by `BETA_CLOSED`, with a newsletter sign-up.
- Voice channels with end-to-end encrypted calls on a self-hosted LiveKit server, with moderation of who speaks.
- Direct messages between people who share a server.
- Text channels, private channels, replies, reactions, formatting, links to a message, search, drafts, unread counts and mentions.
- Online, idle and typing indicators.
- Notification settings per server and channel, kept on the account.
- Images and files on messages (a deploy needs the uploads volume), profile pictures, server icons, descriptions and channel topics, with storage limits.
- Ban, time-out and a moderation log; blocking and reporting; role changes and hand-overs are logged and shown live.
- Invites that expire, can be limited in uses and can need approval, with a join card. A new link replaces the old one.
- Leaving a server, handing it over, renaming it and deleting it.
- A layout for phones with swipeable panels on the server page and the messages.
- A privacy policy, terms of use, community guidelines, a report page and an accessibility statement in Swedish and English, accepted with an age confirmation before use.
- Live updates over server-sent events.

### Changed

- The code a new device shows is sixteen characters, and the device that approves it refuses one more than ten minutes old.
- A person can remove one of their devices from the Encryption block of the messages page.
- A message in an encrypted server reaches an open page without a request: the live event carries the ciphertext, and a group's commits are asked for only when its epoch has moved.
- The servers view, the second-factor screens and the other pages are redrawn, and a channel switch no longer shows a blank list.
- A page that fails while it is drawn offers to try again.
- The README is a short front page; engineering detail is in the engineering notes and stored data in privacy and data. The self-hosting guide is gone.
- The route table and the data model are [generated](docs/routes.md) [from the code](docs/data-model.md), CI fails when they differ, and the other pages state each fact once.
- One date applies to the legal texts, the privacy policy and terms say what the code does, and Konrad Dahl is named as running TheCord privately.
- A visitor on the public pages gets no cookie and loads no Clerk script.
- Messages are ordered by the server's clock.
- The server deletes encrypted messages once every device has fetched them and they are 30 days old.
- A person's own messages stand in the same column as everyone else's.
- The image build needs no database URL.
- The data export holds the data added by the features above.

### Fixed

- In an encrypted server, a guest of a read-only server and a person who is timed out could still post with a request of their own, and a moderator could delete the owner's messages.
- In an encrypted server, a person who left stopped everyone who is not an owner or a moderator from being heard until one of those opened it, and a message that waited was shown as sent.
- A conversation could not be sent in after a contact's new key was accepted, and the safety number's buttons could be out of sight.
- Deleting a private channel on an encrypted service works, and deleting a channel, a conversation or an account deletes its encrypted group.
- A channel read on an encrypted page stays read after a reload, and a newly admitted device opens its composer by itself.
- An encrypted server shows its name once the device has the key, never the row's id, and its owner can make the switch from the settings.
- Signing in on the main address now signs in the chat address, with one second step, no redirect loop and no false new-device mail.
- Signing out, a ban or a removal closes the open live streams.
- A removed member keeps their name on the messages they wrote.
- A sixth open tab no longer makes the others close each other's live stream.
- Input a route cannot store answers 4xx and not 500, and overlapping requests end cleanly.
- Names, descriptions and topics keep their emoji sequences.
- An unknown address answers a real 404 page in its own language.
- Small controls, type sizes and confirmations on the phone and the computer.

### Security

- **Breaking for a deployment:** an account belongs to its Clerk user id, never to an email address, and the site's owner is named in `SITE_OWNER_CLERK_IDS`; `SITE_OWNER_EMAILS` is no longer read.
- A deploy needs `CALLER_HASH_KEY`.
- Next.js is pinned at 16.5.2, which closes the December 15 [security advisory](https://nextjs.org/blog/december-2026-security-release).
- The chat worker loads nothing it could not check, and the signing workflow signs only what the public source builds.
- Encrypted conversations no longer send to a contact's old key, and no private channel can be written in until its group is in use.
- Who reads a channel is logged, and only the owner makes a private channel public.
- A page on another site cannot change anything, and a signed-out visitor cannot make the app buffer a large body.
- Strict security headers on every page and API answer.
- Rate limits and caps on what one person can send, create and upload.
- Files and pictures are served only to those who may read them; members never see each other's email addresses; only owners and moderators see invite links.
- Opening an invite link no longer joins the person.
- The demo login is not in a production build, and the health check says only up or down.

## [1.0.0] - 2026-12-14

The first tagged release: TheCord as it runs in production at [thecord.konradsystems.se](https://thecord.konradsystems.se).

### Added

- Servers: create a server, choose who may write in it (everyone, or only the owner and moderators), and open it straight away.
- Roles: owner, moderator and guest, with rules for who may kick members, delete messages, edit or delete a server and create invites. An optional "Show blocked actions" switch shows the buttons a role lacks permission for, and the server refuses them.
- Invites: every server has a shareable invite link. Paste a link or a code to join as a guest; links work in Swedish and English.
- Chat: a two-column view with messages and the member list, names coloured by role, inline editing of your own messages and loading of older messages in pages.
- Servers page as the home of a signed-in person, listing the servers with the latest message first, with a first-run view for someone who is in no server yet.
- GDPR tools in the settings: export your data as a JSON file, and delete your account. Deleting removes you at Clerk first, anonymises your messages as "Deleted user" and removes your servers, memberships and personal data.
- Sign-in with Google through Clerk, with the Swedish sign-in box completed where Clerk's own Swedish text falls short.
- Swedish and English interface, with the language in the address (Swedish at the root, English under `/en`), a language switch in the header, hreflang links and a sitemap.
- A demo login for trying and developing the app without any Clerk keys, with a switcher between seven invented users.
- A favicon and app icons drawn from the header's T and mustard dot.
- A health endpoint, `GET /api/health`, that reports the sign-in mode and whether Clerk can be reached.
- Self-hosting on a Linux server behind Caddy, after earlier homes on Azure Static Web Apps and Vercel.
- Continuous integration that runs lint and tests on every push and pull request to `main`. A green run on `main` deploys automatically: database migrations first, then an image build that stops on a known high-severity dependency vulnerability, then the container swap.

### Security

- Input is validated with Zod on the client and on the server.
- Security headers on every response: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and a strict `Referrer-Policy`.
- A token is accepted only when it was issued for this app's own origin.
- The container runs as an unprivileged user with a read-only filesystem, no Linux capabilities and limits on CPU and memory.

[Unreleased]: https://github.com/konrad-dahl/TheCord/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/konrad-dahl/TheCord/releases/tag/v1.0.0
