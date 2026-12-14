export type Lang = "en" | "sv";

/**
 * A legal text: a title, the date it applies from and sections of blocks. A block is a paragraph (a string) or a
 * bulleted list (an array of strings). A sentence may carry **bold**, `code` and [label](name) links; the markup is
 * read by src/site/RichText.tsx. Both languages hold the same sections and blocks, each written in its own words.
 */
export type LegalBlock = string | string[];
export type LegalDoc = {
  title: string;
  description: string;
  applies: string;
  sections: { title: string; blocks: LegalBlock[] }[];
};

const privacyEn: LegalDoc = {
  title: "Privacy policy",
  description: "What TheCord stores about you, why, for how long, and how to export or delete it.",
  applies: "Applies from 2026-12-14",
  sections: [
    {
      title: "Controller",
      blocks: [
        "TheCord is a small social platform for closed groups. Konrad Dahl runs it as a private person, and he is the controller of the data in the service.",
        "Send questions about personal data, and requests to have your data corrected, handed over or deleted, to [contact@konradsystems.se](mail).",
      ],
    },
    {
      title: "What we store",
      blocks: [
        [
          "**Account:** your email address and your name, which we copy from Clerk the first time you sign in (if there is no name we use the part of the address before the @), your Clerk id and the time the account was created.",
          "**Acceptance of the terms:** the version of the terms and the privacy policy you accepted, and the time you accepted it. We keep it as proof that you accepted them, and we ask you to accept again when the terms change.",
          "**Servers:** the server's name, its invite code, whether guests may post and when it was created.",
          "**Memberships:** which servers you belong to, your role in each (owner, moderator or guest) and when you joined.",
          "**Messages:** the text of the message, the time it was sent and which server and membership it belongs to. When a message mentions someone, the text holds the mention with that person's id and we store a link from the message to the person.",
          "**Read markers:** for each channel you have read in, the time you have read up to. We keep them to show what is new to you: which channels have unread messages, and how many mention you.",
          "**Replies, reactions and edits:** a message you write as a reply carries a link to the message it answers. A reaction is the emoji, the message and the time, with a link to you; the other members of the server see the emoji with the names of the people who used it. A message you edit carries the time of the last edit.",
        ],
        "We store no password. The app and its database hold no IP addresses, location data or device fingerprints. Whether you are online, idle or typing is kept in the memory of the running server while you are connected and is never written to the database or the backups. The web server keeps a log, described under Hosting and logs.",
      ],
    },
    {
      title: "Why we process the data",
      blocks: [
        "We process the data to give you the service: an account, servers to create and join, roles and chat between members, with a mark on what is new to you. The legal basis is contract under article 6.1(b) of the GDPR, because the processing is needed to carry out the [terms](terms) between you and us.",
        "The server log and the backups rest on legitimate interest under article 6.1(f): being able to detect and investigate abuse and break-ins, and to restore the service after a fault. The same goes for Clerk's protection against abuse. The record of which version of the terms you accepted, and when, rests on legitimate interest too: being able to show that you accepted them. Accepting the terms forms the agreement between you and us, and no processing rests on consent under the GDPR. We make no decisions about you by automatic means and do not profile you.",
      ],
    },
    {
      title: "Who sees what",
      blocks: [
        [
          "**Members of a server** see its messages, with the sender's name and the time, and its member list with names and roles. Whoever joins through the invite link also sees the messages already in the server.",
          "**Roles** decide what members may do: owners and moderators can delete other people's messages and remove members according to their role, and the owner can change roles and delete the server. The full list is under [About TheCord](about).",
          "**Presence and typing:** while you are connected, the members of your servers see whether you are online, idle or offline, and when you are typing in a channel. None of it is stored: it exists only while you are connected and is gone a few seconds after you close the last tab.",
          "**Your email address** is shown to no other user, neither in the interface nor in the data the server sends to members' browsers. Other members see your name. If you have no name, they see the part of the address before the @.",
          "**Outside the server** nobody sees your messages in the service. They are not end-to-end encrypted, and Konrad Dahl, who runs the service, can reach the database as its administrator.",
        ],
        "We do not sell the data and do not use it for advertising.",
      ],
    },
    {
      title: "How long we keep the data",
      blocks: [
        "We have no fixed deletion periods for what you put into the service. The data stays until it is deleted:",
        [
          "**Account:** until you delete it under Settings.",
          "**Acceptance of the terms:** as long as the account exists.",
          "**Membership:** until you are removed from the server or delete the account.",
          "**Read markers:** until you are removed from the server, the channel is deleted or you delete the account.",
          "**Presence and typing:** not stored. They exist while you are connected, and a few seconds after you close the last tab nothing is left.",
          "**Reactions:** until you take them back, the message is deleted or you delete the account.",
          "**Messages:** until you, a moderator or an owner deletes them, or until the server is deleted. When you edit a message the old text is overwritten and no earlier version is kept. If you are removed from a server or delete your account, your messages stay there without any link to you.",
          "**Servers:** until the owner deletes them or deletes their account.",
          "**Server log:** at most 14 days.",
          "**Backups:** at most 7 days. What you delete disappears from the copies within 7 days.",
        ],
      ],
    },
    {
      title: "Export and deletion",
      blocks: [
        "Under Settings you download your data as a JSON file: your profile (with the version of the terms you accepted and when), your memberships, your read markers (the channel and the time), your reactions (the emoji, the message and the time), the messages that mention you (where and when), the servers you own and your messages (with the message each one answers).",
        "You can also delete your account there. This happens in this order:",
        [
          "We delete you at Clerk. If that fails the deletion stops and nothing has been removed here, so you can try again.",
          "We delete your account, your memberships, your read markers, your reactions and the links that record who a message mentions.",
          "Servers you own are deleted with all their members and messages, other people's included.",
          "Your messages in other servers stay with their text but without any link to you, and show as Deleted user. After that nobody can delete them one by one; they go when the server is deleted. If you want any of them gone, delete it first.",
        ],
        "The same Clerk account serves the other services at konradsystems.se that Konrad Dahl runs, so deleting your account here ends the sign-in there too.",
      ],
    },
    {
      title: "Your rights",
      blocks: [
        [
          "**Access (article 15) and portability (article 20):** export your data under Settings, or write to us.",
          "**Rectification (article 16):** your name and email address are copied from Clerk when the account is created. Write to us if something is wrong and we correct it here.",
          "**Erasure (article 17):** delete the account under Settings, or single messages in the server.",
          "**Restriction (article 18):** in some cases you can ask for the processing to be restricted.",
          "**Objection (article 21):** you can object to processing that rests on legitimate interest, that is the server log, the backups and the record of your acceptance of the terms.",
        ],
        "Write to [contact@konradsystems.se](mail) and we answer within one month. You also have the right to complain to the Swedish Authority for Privacy Protection (IMY) at [imy.se](imy).",
      ],
    },
    {
      title: "Clerk and shared responsibility",
      blocks: [
        "Clerk (USA) handles sign-in for us as a processor, under a data processing agreement. The responsibility is shared:",
        [
          "**Clerk holds the sign-in:** email address, name, Google sign-in and your sessions.",
          "**We hold the app data:** servers, memberships and messages, and the link to your person at Clerk: Clerk's id, which we store with the email address and name we copied at the first sign-in.",
          "**When you delete the account** we delete you at Clerk. More about how Clerk handles data is in [Clerk's privacy policy](clerk).",
        ],
        "Clerk loads on every page of ours, signed in or not. Your browser then contacts Clerk's hosts `clerk.konradsystems.se`, `cdn.protect.clerk.com` and `*.client.protect.clerk.com` (sign-in and protection against abuse), and on pages where you are signed in also `img.clerk.com` (your profile picture). Clerk therefore receives your IP address and technical signals from your browser on every visit.",
        "The transfer to the USA takes place, according to Clerk, under the EU standard contractual clauses, and Clerk is covered by the EU-US Data Privacy Framework.",
      ],
    },
    {
      title: "Hosting and logs",
      blocks: [
        "We run TheCord on a server in Germany (Nuremberg) at Hetzner Online GmbH, which is a processor under a data processing agreement. Konrad Dahl administers the server. Servers, memberships and messages sit in the database there and are not sent to any other service.",
        "As web services usually do, our web server logs every request: time, IP address, method, the address of the page without its query string, status code, size and response time. No headers, cookies or content are logged. The log is used to detect and investigate abuse and attacks.",
        "The server is backed up: the database every night, and the whole server every day at Hetzner. How long the log and the copies are kept is stated under How long we keep the data.",
      ],
    },
    {
      title: "Cookies and browser storage",
      blocks: [
        "TheCord sets no cookies of its own and uses none for statistics, analytics or advertising, so there is no cookie banner. The cookies that sign-in needs are set by Clerk, among them `__client_uat`, which tells the page whether you are signed in, and `__session`, your session while you are signed in. Clerk's protection against abuse also keeps technical state in the browser's local storage, for example `__clerk_protect_pid`. We store one setting there ourselves: `debug-mode`, which is saved when you switch Show blocked actions on or off in a server.",
      ],
    },
    {
      title: "Changes",
      blocks: [
        "We update this policy when the service or the processing changes. The latest version is always on this page, and the date at the top says when it applies from.",
      ],
    },
  ],
};

const termsEn: LegalDoc = {
  title: "Terms of use",
  description: "The terms for using TheCord: your account, content and conduct, and what we are responsible for.",
  applies: "Applies from 2026-12-14",
  sections: [
    {
      title: "Who provides the service",
      blocks: [
        "TheCord is a small social platform with closed chat servers. Konrad Dahl runs it as a private person, and in these terms \"we\" means him. The service is free.",
      ],
    },
    {
      title: "Account and sign-in",
      blocks: [
        "To use TheCord you sign in through Clerk, with Google. The first time you sign in we create an account for you in TheCord. The account is personal, and you are responsible for the details being your own and for your sign-in. You must be at least 13 years old to use TheCord.",
        "By signing in and using TheCord you accept these terms. How we handle personal data is described in the [privacy policy](privacy).",
      ],
    },
    {
      title: "Conduct and moderation",
      blocks: [
        "You may not post illegal content, threaten or harass other people, send spam or try to get into accounts, servers or systems that are not yours.",
        "Servers are moderated by their owners and moderators. They can delete messages and remove members according to their role, and the owner can delete the server. Someone who breaks the terms can be removed from a server, and we can suspend or delete accounts that abuse the service.",
      ],
    },
    {
      title: "Your content",
      blocks: [
        "What you write is yours. You give us the right we need to show it to the members of the server where you wrote it: to store it and make it visible to them. You are responsible for being allowed to post what you write. The right lasts as long as the content exists. If you delete a message it ends for that message. If you delete your account, your messages in other people's servers stay without any link to you, and the right applies to them until the server is deleted.",
      ],
    },
    {
      title: "Removal and ending your account",
      blocks: [
        "You can end your use at any time by deleting your account under Settings. What then happens to your data is described in the [privacy policy](privacy). Owners and moderators can remove content and members from their servers, and we can delete content, servers and accounts that break these terms.",
      ],
    },
    {
      title: "The service as it is",
      blocks: [
        "TheCord is a personal project and is provided as it is, with no guarantee that it is always available, free of faults or fit for a particular purpose. We can change or end it, and data can be lost. Export what matters to you under Settings.",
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
        "We can change these terms. The latest version is always on this page, and the date at the top says when it applies from. If you keep using TheCord after a change, the new terms apply to you.",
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

const guidelinesEn: LegalDoc = {
  title: "Community guidelines",
  description: "What is not allowed on TheCord, what server owners and moderators do, and what happens when the rules are broken.",
  applies: "Applies from 2026-12-14",
  sections: [
    {
      title: "About these guidelines",
      blocks: [
        "TheCord is made of closed chat servers where people talk to each other. These guidelines say what we expect from everyone who uses it. They explain the [terms of use](terms), which are the rules that apply. If a guideline and the terms ever differ, the terms decide.",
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
          "**Sexual content involving minors:** any such content, in any form. We remove it at once and can report it to the police.",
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
        "Servers are moderated by their owners and moderators, as the [terms](terms) say. An owner can delete messages, remove members and delete the server. A moderator can delete messages and remove guests. We expect them to:",
        [
          "act on content that breaks these guidelines by deleting the message and removing the person who posted it from the server",
          "apply the rules in the same way to every member, and never use the tools to harass anyone",
          "give the moderator role only to people they trust, and share the invite link only with people they want in the server",
          "send what they cannot or should not handle themselves to us: illegal content, threats of violence and anything involving minors, as described under [Report a problem](report)",
        ],
        "An owner answers for the server. If breaches are allowed to stand in a server, we can delete the server, as the terms allow.",
      ],
    },
    {
      title: "What happens when the rules are broken",
      blocks: [
        "Owners and moderators can delete the message and remove the person from their server. We can suspend or delete the account of someone who abuses the service, and delete content and servers that break the terms.",
        "How firmly we act depends on how serious the breach is. Serious breaches, such as sexual content involving minors, threats of violence or an attempt to break into other people's accounts, can lead to deletion of the account at once and to a report to the police. We do not promise a warning first.",
        "If you think a decision of ours is wrong, write to [contact@konradsystems.se](mail) and we look at it again.",
      ],
    },
    {
      title: "See something that breaks the rules",
      blocks: [
        "Read how to tell us on the page [Report a problem](report).",
      ],
    },
  ],
};

const reportEn: LegalDoc = {
  title: "Report a problem",
  description: "How to report abuse, illegal content or a security problem on TheCord, and what we do with a report.",
  applies: "Applies from 2026-12-14",
  sections: [
    {
      title: "Report abuse or illegal content",
      blocks: [
        "For an ordinary rule break in a server, the server's owner or moderators can often act fastest. Write to us when the content is illegal, when it involves threats or minors, when the moderators do not act, or when the owner is the problem.",
        "Write to [contact@konradsystems.se](mail) and include:",
        [
          "the name of the server",
          "the invite link to the server, or details of the message: who wrote it, roughly when, and what it said",
          "a description of what happened and why you think it breaks the [community guidelines](guidelines) or the [terms](terms)",
        ],
        "A screenshot helps.",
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
        "We read every report, look at the server and the content it points to, and decide what to do under the [terms](terms) and the [guidelines](guidelines): delete content, remove a member from a server, suspend or delete an account, or delete a server. We may write back to ask for more details.",
        "TheCord is run by one person, so we cannot promise how fast we answer.",
      ],
    },
    {
      title: "Your name stays with us",
      blocks: [
        "We never tell the reported person who reported them. The one exception is information that the law requires us to give to an authority.",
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

const accessibilityEn: LegalDoc = {
  title: "Accessibility",
  description: "What TheCord does for accessibility, the gaps we know of, and how to report an accessibility problem.",
  applies: "Applies from 2026-12-14",
  sections: [
    {
      title: "Where we stand",
      blocks: [
        "We want TheCord to work with a keyboard, a screen reader, zoom and a phone. TheCord is a small project run by Konrad Dahl as a private person. It has had no external audit. This page lists what we have checked in the code and the gaps we have found, and we update it when we fix a gap or find a new one.",
      ],
    },
    {
      title: "What TheCord supports",
      blocks: [
        [
          "**Keyboard:** the pages are built from links, buttons and form fields, so Tab reaches them. Escape closes the dialogs for creating and joining a server and cancels the editing of a message.",
          "**Visible focus:** every link and button shows a 2 px mustard outline when you reach it with the keyboard. Text fields show a mustard border and a soft glow.",
          "**The language of the page:** each page states its language in the html element, `sv` on the Swedish pages and `en` on the English ones. The language switch states the language of the page it leads to, and the combined 404 page marks each language section.",
          "**Text that scales:** type sizes and spacing are in rem, the pages can be zoomed in the browser, and the layout adapts to narrow screens.",
          "**Colour contrast:** on the charcoal background, the main text has a contrast of 14:1, the secondary text 7.6:1, the mustard accent and the links 7.7:1 and error text 7.9:1. The dark text on mustard buttons has 7.5:1. All of them are above the 4.5:1 that WCAG 2.2 level AA asks for text.",
          "**Reduced motion:** when your system asks for less motion, animations and transitions are cut to almost nothing.",
          "**Structure and labels:** the pages have a header, a labelled main navigation that marks the current page, a main area and a footer. Form fields have labels, buttons that show only an icon have a text label for screen readers, errors are announced as alerts and the connection note in a chat as a status.",
        ],
      ],
    },
    {
      title: "Known gaps",
      blocks: [
        [
          "**No skip link:** there is no link that jumps past the header to the main content, so a keyboard user tabs through the header on every page.",
          "**Dialogs:** the dialogs for creating and joining a server mark themselves as dialogs and move focus to their first field. They do not keep focus inside while they are open, and focus does not return to the button that opened them.",
          "**New chat messages are not announced:** the message list is not a live region, so a screen reader does not read out a new message when it arrives.",
          "**The browser's text size setting:** the base size is fixed at 16 px (14 px on a phone), so changing the default text size in the browser has no effect. Zooming works.",
          "**Weak borders:** the edges of text fields and cards have a contrast of about 1.3:1 against their surface, below the 3:1 that WCAG asks for the boundaries of controls.",
          "**Quiet text:** placeholder and hint text has a contrast of 5.6:1 on the page background, and just under 4.5:1 on the lightest surface colour of the palette.",
          "**Sign-in and the account menu:** these are Clerk's. We set their colours and language, and the rest of their accessibility is Clerk's.",
          "**Server messages:** an error from the server that has no Swedish text is shown in English on a Swedish page, without a language mark.",
        ],
      ],
    },
    {
      title: "Report an accessibility problem",
      blocks: [
        "If something on TheCord does not work for you, write to [contact@konradsystems.se](mail). Tell us the address of the page, what you tried to do, and which browser and assistive technology you use. We read every message and fix what we can, and it helps if you say what blocks you most.",
        "To report abuse or a security problem, see [Report a problem](report).",
      ],
    },
  ],
};

const privacySv: LegalDoc = {
  title: "Integritetspolicy",
  description: "Vad TheCord sparar om dig, varför, hur länge och hur du exporterar eller raderar det.",
  applies: "Gäller från 2026-12-14",
  sections: [
    {
      title: "Personuppgiftsansvarig",
      blocks: [
        "TheCord är en liten social plattform för slutna grupper. Den drivs av Konrad Dahl som privatperson, och han är personuppgiftsansvarig för uppgifterna i tjänsten.",
        "Frågor om personuppgifter, och begäran om att få dina uppgifter rättade, utlämnade eller raderade, skickar du till [contact@konradsystems.se](mail).",
      ],
    },
    {
      title: "Vilka uppgifter vi sparar",
      blocks: [
        [
          "**Konto:** din e-postadress och ditt namn, som vi kopierar från Clerk när du loggar in första gången (saknas namnet använder vi delen av e-postadressen före @), Clerks id för dig och tidpunkten då kontot skapades.",
          "**Godkännande av villkoren:** vilken version av användarvillkoren och integritetspolicyn du godkände och när du gjorde det. Vi sparar det som bevis på att du godkände dem, och ber dig godkänna på nytt när villkoren ändras.",
          "**Servrar:** serverns namn, dess inbjudningskod, om gäster får skriva och när den skapades.",
          "**Medlemskap:** vilka servrar du är med i, din roll i varje (ägare, moderator eller gäst) och när du gick med.",
          "**Meddelanden:** meddelandets text, tidpunkten då det skickades och vilken server och vilket medlemskap det hör till. När ett meddelande nämner någon innehåller texten omnämnandet med personens id, och vi sparar en koppling från meddelandet till personen.",
          "**Läsmarkörer:** för varje kanal du har läst i, tidpunkten du har läst fram till. Vi sparar dem för att visa vad som är nytt för dig: vilka kanaler som har olästa meddelanden och hur många av dem som nämner dig.",
          "**Svar, reaktioner och redigeringar:** ett meddelande du skriver som svar har en länk till meddelandet det svarar på. En reaktion är emojin, meddelandet och tidpunkten, med en länk till dig; de andra medlemmarna i servern ser emojin med namnen på dem som har använt den. Ett meddelande du redigerar får tidpunkten för den senaste redigeringen.",
        ],
        "Vi sparar inget lösenord. Appen och databasen innehåller inga IP-adresser, positionsuppgifter eller enhetsavtryck. Uppgiften om du är online, inaktiv eller håller på att skriva finns bara i den körande serverns minne medan du är ansluten och skrivs aldrig till databasen eller säkerhetskopiorna. Webbservern för en logg, som beskrivs under Drift och loggar.",
      ],
    },
    {
      title: "Varför vi behandlar uppgifterna",
      blocks: [
        "Vi behandlar uppgifterna för att ge dig tjänsten: ett konto, servrar att skapa och gå med i, roller och chatt mellan medlemmarna, med en markering av det som är nytt för dig. Den rättsliga grunden är avtal enligt artikel 6.1 b i dataskyddsförordningen (GDPR), eftersom behandlingen behövs för att fullgöra [villkoren](terms) mellan dig och oss.",
        "Serverloggen och säkerhetskopiorna bygger på berättigat intresse enligt artikel 6.1 f: att kunna upptäcka och utreda missbruk och intrång och att kunna återställa tjänsten efter ett fel. Det gäller också Clerks skydd mot missbruk. Uppgiften om vilken version av villkoren du godkände, och när, bygger också på berättigat intresse: att kunna visa att du godkände dem. Godkännandet av villkoren ingår avtalet mellan dig och oss, och ingen behandling bygger på samtycke enligt GDPR. Vi fattar inga automatiserade beslut om dig och gör ingen profilering.",
      ],
    },
    {
      title: "Vem som ser vad",
      blocks: [
        [
          "**Medlemmar i en server** ser serverns meddelanden, med avsändarens namn och tid, och serverns medlemslista med namn och roller. Den som går med via inbjudningslänken ser också de meddelanden som redan finns i servern.",
          "**Rollerna** avgör vad medlemmarna får göra: ägare och moderatorer kan radera andras meddelanden och ta bort medlemmar enligt sin roll, och ägaren kan ändra roller och radera servern. Hela listan finns under [Om TheCord](about).",
          "**Närvaro och skrivning:** medan du är ansluten ser medlemmarna i dina servrar om du är online, inaktiv eller offline, och när du skriver i en kanal. Inget av det sparas: det finns bara medan du är ansluten och är borta några sekunder efter att du stängt den sista fliken.",
          "**Din e-postadress** visas för ingen annan användare, varken i gränssnittet eller i de uppgifter servern skickar till medlemmarnas webbläsare. Andra medlemmar ser ditt namn. Har du inget namn ser de delen av adressen före @.",
          "**Utanför servern** ser ingen dina meddelanden i tjänsten. De är inte end-to-end-krypterade, och Konrad Dahl, som driver tjänsten, når databasen som administratör.",
        ],
        "Vi säljer inte uppgifterna och använder dem inte till reklam.",
      ],
    },
    {
      title: "Hur länge vi sparar uppgifterna",
      blocks: [
        "Vi har inga fasta gallringstider för det du lägger in i tjänsten. Uppgifterna finns kvar tills de raderas:",
        [
          "**Konto:** tills du raderar det under Inställningar.",
          "**Godkännande av villkoren:** så länge kontot finns.",
          "**Medlemskap:** tills du tas bort ur servern eller raderar kontot.",
          "**Läsmarkörer:** tills du tas bort ur servern, kanalen raderas eller du raderar kontot.",
          "**Närvaro och skrivning:** sparas inte. De finns medan du är ansluten, och några sekunder efter att du stängt den sista fliken finns inget kvar.",
          "**Reaktioner:** tills du tar tillbaka dem, meddelandet raderas eller du raderar kontot.",
          "**Meddelanden:** tills du, en moderator eller en ägare raderar dem, eller tills servern raderas. Redigerar du ett meddelande skrivs den gamla texten över, och ingen tidigare version sparas. Tas du bort ur en server, eller raderar du kontot, ligger dina meddelanden kvar där utan koppling till dig.",
          "**Servrar:** tills ägaren raderar dem eller raderar sitt konto.",
          "**Serverlogg:** högst 14 dagar.",
          "**Säkerhetskopior:** högst 7 dagar. Det du raderar försvinner ur kopiorna inom 7 dagar.",
        ],
      ],
    },
    {
      title: "Exportera och radera",
      blocks: [
        "Under Inställningar laddar du ned dina uppgifter som en JSON-fil: din profil (med versionen av villkoren du godkände och när), dina medlemskap, dina läsmarkörer (kanalen och tidpunkten), dina reaktioner (emojin, meddelandet och tidpunkten), de meddelanden som nämner dig (var och när), servrarna du äger och dina meddelanden (med meddelandet var och ett svarar på).",
        "Där raderar du också kontot. Det sker i den här ordningen:",
        [
          "Vi raderar dig hos Clerk. Misslyckas det stoppas raderingen och inget har tagits bort hos oss, så du kan försöka igen.",
          "Vi raderar ditt konto, dina medlemskap, dina läsmarkörer, dina reaktioner och kopplingarna som visar vem ett meddelande nämner.",
          "Servrar du äger raderas med alla sina medlemmar och meddelanden, även andras.",
          "Dina meddelanden i andra servrar blir kvar med sin text men utan koppling till dig, och visas som Raderad användare. Därefter kan ingen radera dem ett och ett; de försvinner när servern raderas. Vill du bli av med något av dem, radera det först.",
        ],
        "Samma Clerk-konto används av de andra tjänsterna på konradsystems.se som drivs av Konrad Dahl, så när du raderar kontot här upphör inloggningen också där.",
      ],
    },
    {
      title: "Dina rättigheter",
      blocks: [
        [
          "**Tillgång (artikel 15) och dataportabilitet (artikel 20):** exportera dina uppgifter under Inställningar, eller skriv till oss.",
          "**Rättelse (artikel 16):** namn och e-postadress kopieras från Clerk när kontot skapas. Skriv till oss om något är fel, så rättar vi det hos oss.",
          "**Radering (artikel 17):** radera kontot under Inställningar, eller enstaka meddelanden i servern.",
          "**Begränsning (artikel 18):** du kan i vissa fall begära att behandlingen begränsas.",
          "**Invändning (artikel 21):** du kan invända mot behandling som bygger på berättigat intresse, alltså serverloggen, säkerhetskopiorna och uppgiften om ditt godkännande av villkoren.",
        ],
        "Skriv till [contact@konradsystems.se](mail) så svarar vi inom en månad. Du har också rätt att lämna klagomål till Integritetsskyddsmyndigheten (IMY) på [imy.se](imy).",
      ],
    },
    {
      title: "Clerk och delat ansvar",
      blocks: [
        "Clerk (USA) sköter inloggningen åt oss som personuppgiftsbiträde, med ett personuppgiftsbiträdesavtal. Ansvaret är delat:",
        [
          "**Clerk håller inloggningen:** e-postadress, namn, inloggningen med Google och dina sessioner.",
          "**Vi håller appens uppgifter:** servrar, medlemskap och meddelanden, och länken till din person hos Clerk: Clerks id, som vi sparar tillsammans med e-postadressen och namnet vi kopierade vid första inloggningen.",
          "**Raderar du kontot** raderar vi dig hos Clerk. Mer om hur Clerk behandlar uppgifter finns i [Clerks integritetspolicy](clerk).",
        ],
        "Clerk laddas på varje sida hos oss, även när du inte är inloggad. Din webbläsare kontaktar då Clerks värdar `clerk.konradsystems.se`, `cdn.protect.clerk.com` och `*.client.protect.clerk.com` (inloggning och skydd mot missbruk), och på sidor där du är inloggad också `img.clerk.com` (din profilbild). Clerk får därför din IP-adress och tekniska signaler från din webbläsare vid varje besök.",
        "Överföringen till USA sker enligt Clerk med EU:s standardavtalsklausuler, och Clerk omfattas av EU–US Data Privacy Framework.",
      ],
    },
    {
      title: "Drift och loggar",
      blocks: [
        "Vi kör TheCord på en server i Tyskland (Nürnberg) hos Hetzner Online GmbH, som är personuppgiftsbiträde enligt ett personuppgiftsbiträdesavtal. Konrad Dahl administrerar servern. Servrar, medlemskap och meddelanden ligger i databasen där och skickas inte till någon annan tjänst.",
        "Som webbtjänster brukar göra loggar vår webbserver varje anrop: tid, IP-adress, metod, sidans adress utan frågedel, svarskod, storlek och svarstid. Inga rubriker, cookies eller innehåll loggas. Loggen används för att upptäcka och utreda missbruk och attacker.",
        "Servern säkerhetskopieras: databasen varje natt och hela servern varje dag hos Hetzner. Hur länge loggen och kopiorna sparas står under Hur länge vi sparar uppgifterna.",
      ],
    },
    {
      title: "Cookies och lagring i webbläsaren",
      blocks: [
        "TheCord sätter inga egna cookies och använder inga cookies för statistik, analys eller reklam, så det finns ingen cookiebanner. De cookies som inloggningen behöver sätts av Clerk, bland dem `__client_uat`, som talar om för sidan om du är inloggad, och `__session`, din session medan du är inloggad. Clerks skydd mot missbruk sparar dessutom tekniskt tillstånd i webbläsarens lokala lagring, till exempel `__clerk_protect_pid`. Vi sparar själva en enda inställning där: `debug-mode`, som sparas när du slår på eller av Visa blockerade åtgärder i en server.",
      ],
    },
    {
      title: "Ändringar",
      blocks: [
        "Vi uppdaterar den här policyn när tjänsten eller behandlingen ändras. Den senaste versionen finns alltid på den här sidan, och datumet överst anger från när den gäller.",
      ],
    },
  ],
};

const termsSv: LegalDoc = {
  title: "Användarvillkor",
  description: "Villkoren för att använda TheCord: konto, innehåll och uppförande, och vad vi ansvarar för.",
  applies: "Gäller från 2026-12-14",
  sections: [
    {
      title: "Vem som tillhandahåller tjänsten",
      blocks: [
        "TheCord är en liten social plattform med slutna chattservrar. Den drivs av Konrad Dahl som privatperson, och i de här villkoren betyder ”vi” honom. Tjänsten är gratis.",
      ],
    },
    {
      title: "Konto och inloggning",
      blocks: [
        "För att använda TheCord loggar du in via Clerk, med Google. Första gången du loggar in skapar vi ett konto åt dig i TheCord. Kontot är personligt, och du ansvarar för att uppgifterna är dina egna och för din inloggning. Du måste ha fyllt 13 år för att använda TheCord.",
        "Genom att logga in och använda TheCord godkänner du de här villkoren. Hur vi behandlar personuppgifter beskrivs i [integritetspolicyn](privacy).",
      ],
    },
    {
      title: "Uppförande och moderering",
      blocks: [
        "Du får inte lägga ut olagligt innehåll, hota eller trakassera andra, skicka skräppost eller försöka ta dig in på konton, servrar eller system som inte är dina.",
        "Servrarna modereras av sina ägare och moderatorer. De kan radera meddelanden och ta bort medlemmar enligt sin roll, och ägaren kan radera servern. Den som bryter mot villkoren kan tas bort ur en server, och vi kan stänga av eller radera konton som missbrukar tjänsten.",
      ],
    },
    {
      title: "Ditt innehåll",
      blocks: [
        "Det du skriver är ditt. Du ger oss den rätt vi behöver för att visa det för medlemmarna i den server där du skrev det: att lagra det och göra det synligt för dem. Du ansvarar för att du får lägga ut det du skriver. Rätten gäller så länge innehållet finns kvar. Raderar du ett meddelande upphör den för just det meddelandet. Raderar du kontot blir dina meddelanden i andras servrar kvar utan koppling till dig, och rätten gäller för dem tills servern raderas.",
      ],
    },
    {
      title: "Borttagning och avslut",
      blocks: [
        "Du kan sluta använda TheCord när som helst genom att radera ditt konto under Inställningar. Vad som då händer med dina uppgifter beskrivs i [integritetspolicyn](privacy). Ägare och moderatorer kan ta bort innehåll och medlemmar ur sina servrar, och vi kan radera innehåll, servrar och konton som bryter mot villkoren.",
      ],
    },
    {
      title: "Tjänsten i befintligt skick",
      blocks: [
        "TheCord är ett personligt projekt och tillhandahålls i befintligt skick, utan garantier för att tjänsten alltid är tillgänglig, felfri eller passar ett visst ändamål. Vi kan ändra eller avsluta den, och uppgifter kan gå förlorade. Exportera det som är viktigt för dig under Inställningar.",
      ],
    },
    {
      title: "Ansvar",
      blocks: [
        "Vi ansvarar inte för indirekta skador som uppstår när du använder TheCord, och vårt ansvar är begränsat så långt svensk lag tillåter. Det gäller inte skador vi orsakar med uppsåt eller genom grov vårdslöshet, och villkoren inskränker inte rättigheter du har enligt tvingande lag.",
      ],
    },
    {
      title: "Ändringar",
      blocks: [
        "Vi kan ändra villkoren. Den senaste versionen finns alltid på den här sidan, och datumet överst anger från när den gäller. Fortsätter du använda TheCord efter en ändring gäller de nya villkoren för dig.",
      ],
    },
    {
      title: "Tillämplig lag och kontakt",
      blocks: [
        "Svensk rätt gäller för de här villkoren. Frågor om dem och om tjänsten skickar du till [contact@konradsystems.se](mail).",
      ],
    },
  ],
};

const guidelinesSv: LegalDoc = {
  title: "Riktlinjer för gemenskapen",
  description: "Vad som inte är tillåtet på TheCord, vad serveragare och moderatorer gör och vad som händer när reglerna bryts.",
  applies: "Gäller från 2026-12-14",
  sections: [
    {
      title: "Om riktlinjerna",
      blocks: [
        "TheCord består av slutna chattservrar där människor pratar med varandra. Riktlinjerna säger vad vi förväntar oss av alla som använder tjänsten. De förklarar [användarvillkoren](terms), som är de regler som gäller. Skiljer sig en riktlinje från villkoren är det villkoren som gäller.",
      ],
    },
    {
      title: "Vem som får använda TheCord",
      blocks: [
        "Du måste ha fyllt 13 år för att använda TheCord, som [villkoren](terms) säger. Vi kan radera ett konto som tillhör någon som är yngre. Känner du till ett sådant konto, berätta det för oss på sidan [Rapportera ett problem](report).",
      ],
    },
    {
      title: "Vad som inte är tillåtet",
      blocks: [
        "Inget av det här är tillåtet någonstans på TheCord: i meddelanden, i servernamn eller i något annat du lägger ut.",
        [
          "**Olagligt innehåll:** allt som strider mot svensk lag.",
          "**Hot och trakasserier:** att hota människor, att fortsätta kontakta någon som vill bli lämnad i fred och att skicka oönskade meddelanden till en person gång på gång.",
          "**Hat:** att angripa eller förnedra människor på grund av etniskt ursprung, hudfärg, religion, kön, könsidentitet, sexuell läggning eller funktionsnedsättning.",
          "**Sexuellt innehåll som rör barn:** allt sådant innehåll, i vilken form det än är. Vi tar bort det direkt och kan polisanmäla det.",
          "**Skräppost och bedrägerier:** oönskade massutskick och reklam, vilseledande länkar och att lura människor att lämna ifrån sig pengar, lösenord eller personuppgifter.",
          "**Spridning av privata uppgifter (doxxning):** att sprida någon annans privata uppgifter, som hemadress, telefonnummer, personnummer eller e-postadress, utan samtycke.",
          "**Att utge sig för någon annan:** att låtsas vara en annan person, en moderator eller TheCord.",
          "**Angrepp på konton och servrar:** att försöka ta sig in på konton, servrar eller system som inte är dina, eller att slå ut eller överbelasta TheCord.",
        ],
      ],
    },
    {
      title: "Vad ägare och moderatorer gör",
      blocks: [
        "Servrarna modereras av sina ägare och moderatorer, som [villkoren](terms) säger. En ägare kan radera meddelanden, ta bort medlemmar och radera servern. En moderator kan radera meddelanden och ta bort gäster. Vi förväntar oss att de:",
        [
          "agerar mot innehåll som bryter mot riktlinjerna genom att radera meddelandet och ta bort den som lade ut det ur servern",
          "tillämpar reglerna lika för alla medlemmar och aldrig använder verktygen för att trakassera någon",
          "ger moderatorrollen bara till personer de litar på och delar inbjudningslänken bara med dem de vill ha i servern",
          "lämnar vidare till oss det de inte kan eller bör hantera själva: olagligt innehåll, hot om våld och allt som rör barn, som det beskrivs under [Rapportera ett problem](report)",
        ],
        "En ägare ansvarar för sin server. Om överträdelser får stå kvar i en server kan vi radera servern, som villkoren tillåter.",
      ],
    },
    {
      title: "Vad som händer när reglerna bryts",
      blocks: [
        "Ägare och moderatorer kan radera meddelandet och ta bort personen ur sin server. Vi kan stänga av eller radera kontot för den som missbrukar tjänsten, och radera innehåll och servrar som bryter mot villkoren.",
        "Hur hårt vi agerar beror på hur allvarlig överträdelsen är. Allvarliga överträdelser, som sexuellt innehåll som rör barn, hot om våld eller försök att ta sig in på andras konton, kan leda till att kontot raderas direkt och till en polisanmälan. Vi lovar ingen varning i förväg.",
        "Tycker du att ett beslut från oss är fel, skriv till [contact@konradsystems.se](mail) så tittar vi på det igen.",
      ],
    },
    {
      title: "Ser du något som bryter mot reglerna",
      blocks: [
        "Så här berättar du det för oss: läs sidan [Rapportera ett problem](report).",
      ],
    },
  ],
};

const reportSv: LegalDoc = {
  title: "Rapportera ett problem",
  description: "Så rapporterar du missbruk, olagligt innehåll eller ett säkerhetsproblem på TheCord, och vad vi gör med en rapport.",
  applies: "Gäller från 2026-12-14",
  sections: [
    {
      title: "Rapportera missbruk eller olagligt innehåll",
      blocks: [
        "Vid en vanlig regelöverträdelse i en server kan serverns ägare eller moderatorer ofta agera snabbast. Skriv till oss när innehållet är olagligt, när det rör hot eller barn, när moderatorerna inte agerar eller när det är ägaren som är problemet.",
        "Skriv till [contact@konradsystems.se](mail) och ta med:",
        [
          "serverns namn",
          "inbjudningslänken till servern, eller uppgifter om meddelandet: vem som skrev det, ungefär när och vad det sa",
          "en beskrivning av vad som hände och varför du tycker att det bryter mot [riktlinjerna för gemenskapen](guidelines) eller [villkoren](terms)",
        ],
        "En skärmbild hjälper.",
      ],
    },
    {
      title: "Rapportera ett säkerhetsproblem",
      blocks: [
        "En svaghet i själva TheCord, till exempel ett sätt att läsa andras meddelanden eller att agera med en roll du inte har, rapporterar du genom källkodsarkivets privata sårbarhetsrapportering: öppna fliken [Security på GitHub](security) och välj Report a vulnerability. Du kan också skriva till [contact@konradsystems.se](mail).",
        "Lägg inte ut svagheten offentligt, och testa bara mot ditt eget konto och dina egna uppgifter.",
      ],
    },
    {
      title: "Vad vi gör med en rapport",
      blocks: [
        "Vi läser varje rapport, tittar på servern och innehållet den pekar på och beslutar vad som ska göras enligt [villkoren](terms) och [riktlinjerna](guidelines): radera innehåll, ta bort en medlem ur en server, stänga av eller radera ett konto eller radera en server. Vi kan skriva tillbaka och be om fler uppgifter.",
        "TheCord drivs av en person, så vi kan inte lova hur snabbt vi svarar.",
      ],
    },
    {
      title: "Ditt namn stannar hos oss",
      blocks: [
        "Vi berättar aldrig för den som rapporteras vem som har rapporterat. Det enda undantaget är uppgifter som vi enligt lag måste lämna till en myndighet.",
      ],
    },
    {
      title: "Om någon är i fara",
      blocks: [
        "Är någon i akut fara eller pågår ett brott, ring polisen först: **112** i Sverige. TheCord är ingen larmtjänst, och vi kan inte svara på några minuter.",
      ],
    },
  ],
};

const accessibilitySv: LegalDoc = {
  title: "Tillgänglighet",
  description: "Vad TheCord gör för tillgängligheten, de brister vi känner till och hur du rapporterar ett tillgänglighetsproblem.",
  applies: "Gäller från 2026-12-14",
  sections: [
    {
      title: "Där vi står",
      blocks: [
        "Vi vill att TheCord ska fungera med tangentbord, skärmläsare, zoom och mobil. TheCord är ett litet projekt som Konrad Dahl driver som privatperson. Det har inte granskats av någon utomstående. Den här sidan listar vad vi har kontrollerat i koden och de brister vi har hittat, och vi uppdaterar den när vi rättar en brist eller hittar en ny.",
      ],
    },
    {
      title: "Vad TheCord stöder",
      blocks: [
        [
          "**Tangentbord:** sidorna är byggda av länkar, knappar och formulärfält, så Tab når dem. Escape stänger dialogerna för att skapa och gå med i en server och avbryter redigeringen av ett meddelande.",
          "**Synlig fokusmarkering:** varje länk och knapp får en senapsgul kontur på 2 px när du når den med tangentbordet. Textfält får en senapsgul kant och ett mjukt sken.",
          "**Sidans språk:** varje sida anger sitt språk i html-elementet, `sv` på de svenska sidorna och `en` på de engelska. Språkknappen anger språket på sidan den leder till, och den gemensamma 404-sidan märker upp varje språkavsnitt.",
          "**Text som skalar:** typstorlekar och avstånd anges i rem, sidorna går att zooma i webbläsaren och layouten anpassar sig till smala skärmar.",
          "**Färgkontrast:** på den kolgrå bakgrunden har brödtexten kontrasten 14:1, den sekundära texten 7,6:1, den senapsgula accenten och länkarna 7,7:1 och felmeddelanden 7,9:1. Den mörka texten på senapsgula knappar har 7,5:1. Alla ligger över de 4,5:1 som WCAG 2.2 nivå AA kräver för text.",
          "**Minskad rörelse:** när ditt system ber om mindre rörelse kortas animationer och övergångar till nästan ingenting.",
          "**Struktur och etiketter:** sidorna har sidhuvud, en namngiven huvudnavigering som markerar aktuell sida, ett huvudområde och en sidfot. Formulärfält har etiketter, knappar som bara visar en ikon har en text för skärmläsare, fel läses upp som varningar och anslutningsraden i en chatt som en status.",
        ],
      ],
    },
    {
      title: "Kända brister",
      blocks: [
        [
          "**Ingen hoppa-över-länk:** det finns ingen länk som hoppar förbi sidhuvudet till huvudinnehållet, så den som använder tangentbord tabbar genom sidhuvudet på varje sida.",
          "**Dialoger:** dialogerna för att skapa och gå med i en server märker upp sig som dialoger och flyttar fokus till sitt första fält. De håller inte kvar fokus inuti medan de är öppna, och fokus går inte tillbaka till knappen som öppnade dem.",
          "**Nya chattmeddelanden läses inte upp:** meddelandelistan är inte ett live-område, så en skärmläsare läser inte upp ett nytt meddelande när det kommer.",
          "**Webbläsarens inställning för textstorlek:** grundstorleken är fast 16 px (14 px på mobil), så en ändrad standardtextstorlek i webbläsaren får ingen effekt. Zoom fungerar.",
          "**Svaga kanter:** kanterna på textfält och kort har en kontrast på ungefär 1,3:1 mot sin yta, under de 3:1 som WCAG kräver för kontrollernas avgränsning.",
          "**Dämpad text:** platshållar- och hjälptext har kontrasten 5,6:1 mot sidans bakgrund, och strax under 4,5:1 mot den ljusaste ytfärgen i paletten.",
          "**Inloggningen och kontomenyn:** de kommer från Clerk. Vi sätter deras färger och språk, och resten av deras tillgänglighet är Clerks.",
          "**Servermeddelanden:** ett fel från servern som saknar svensk text visas på engelska på en svensk sida, utan språkmarkering.",
        ],
      ],
    },
    {
      title: "Rapportera ett tillgänglighetsproblem",
      blocks: [
        "Fungerar något på TheCord inte för dig, skriv till [contact@konradsystems.se](mail). Berätta sidans adress, vad du försökte göra och vilken webbläsare och vilket hjälpmedel du använder. Vi läser varje meddelande och rättar det vi kan, och det hjälper om du säger vad som hindrar dig mest.",
        "Vill du rapportera missbruk eller ett säkerhetsproblem, se [Rapportera ett problem](report).",
      ],
    },
  ],
};

const en = {
  htmlLang: "en",
  dateLocale: "en-GB",
  meta: { description: "Connect with your circles" },
  common: {
    cancel: "Cancel",
    yes: "Yes",
    no: "No",
    yourServers: "Your servers",
    unknownError: "Unknown error",
    roles: { OWNER: "Owner", MODERATOR: "Moderator", GUEST: "Guest" } as Record<string, string>,
    rolesPlural: { OWNER: "Owner", MODERATOR: "Moderators", GUEST: "Guests" } as Record<string, string>,
  },
  header: {
    servers: "Servers",
    settings: "Settings",
    mainNav: "Main",
    signIn: "Sign in",
    demoUser: "Demo user",
    demoSignedOut: "Signed out",
  },
  footer: { builtBy: "Built by", about: "About TheCord", source: "Source on GitHub", privacy: "Privacy policy", terms: "Terms of use", guidelines: "Community guidelines", report: "Report a problem", accessibility: "Accessibility" },
  notFound: {
    title: "Page not found",
    text: "The address is wrong, or the page was removed.",
    back: "Back to the start",
  },
  landing: {
    title: "Chat servers for closed groups",
    lead: "Create a server, share its invite link and talk. Owners, moderators and guests each get the permissions their role carries.",
    continue: "Open your servers",
    openDemo: "Open the demo",
    google: "Continue with Google",
    refused: "You are signed in, but the sign-in could not be connected to an account here. Sign out and try again, or write to contact@konradsystems.se if it keeps happening.",
    signOut: "Sign out",
    note: "We built this as a showcase project. You can export or delete everything you create from Settings.",
    consent: "By signing in you accept the [terms](terms) and the [privacy policy](privacy).",
    tableCaption: "Who can do what",
    tableAction: "Action",
    abilities: [
      { action: "Post in a server that is read only for guests", allowed: [true, true, false] },
      { action: "Delete their own messages", allowed: [true, true, true] },
      { action: "Delete messages from guests and moderators", allowed: [true, true, false] },
      { action: "Remove a guest", allowed: [true, true, false] },
      { action: "Remove a moderator", allowed: [true, false, false] },
      { action: "Change someone's role", allowed: [true, false, false] },
      { action: "Delete the server", allowed: [true, false, false] },
    ] as { action: string; allowed: [boolean, boolean, boolean] }[],
    howTitle: "How it works",
    steps: [
      {
        title: "Create a server",
        text: "Give it a name. Mark it read only for guests when only owners and moderators should post.",
      },
      {
        title: "Invite people",
        text: "Every server has its own invite link. Whoever opens it signs in and joins as a guest.",
      },
      {
        title: "Promote moderators",
        text: "Owners make guests moderators. We check the role on every request, whatever the page shows.",
      },
    ],
    whereTitle: "Where we run it",
    where:
      "We run TheCord in one container, with its own PostgreSQL database, on one server. Signing in is the only call we make to an outside service, and that service is Clerk.",
  },
  servers: {
    title: "Servers",
    lede: "Open a server to chat, or copy its invite link to bring someone in.",
    create: "Create server",
    emptyTitle: "No servers yet",
    emptyText: "Create one, then share its invite link. Anyone who opens the link joins as a guest.",
    createFirst: "Create your first server",
    joinWithInvite: "Join with invite",
    welcome: (name: string) => `Welcome, ${name}`,
    welcomeLede: "Here at TheCord we keep everything in closed groups. You are not in one yet: start your own, or join one you were invited to.",
    startTitle: "Start a server",
    startText: "You become its owner. Choose who can post, then share the invite link with the people who belong there.",
    joinTitle: "Join with an invite",
    joinText: "Paste the link or code you were sent. You join as a guest.",
    joinLabel: "Invite link or code",
    joinPlaceholder: "Paste it here",
    join: "Join",
    joinInvalid: "This does not look like an invite. Paste the whole link, or the code at its end.",
    rolesLink: "See who can do what",
    noMessages: "No messages yet",
    members: (n: number) => `${n} ${n === 1 ? "member" : "members"}`,
    guestsReadOnly: "Guests read only",
    guestsReadOnlyIn: (name: string) => `Guests read only in ${name}`,
    confirmDelete: (name: string) => `Delete ${name}? Its members and messages are deleted with it.`,
    keep: "Keep it",
    deleteServer: "Delete server",
    delete: "Delete",
    copyLink: "Copy invite link",
    linkCopied: "Link copied",
    open: "Open",
    createTitle: "Create a server",
    name: "Name",
    namePlaceholder: "Design Review",
    typeLegend: "Who can post?",
    typeOpen: "Everyone",
    typeOpenText: "Guests, moderators and owners can all post.",
    typeRestricted: "Guests read only",
    typeRestrictedText: "Only owners and moderators post. Guests read.",
    creating: "Creating...",
  },
  settings: {
    title: "Settings",
    account: "Account",
    name: "Name",
    notSet: "Not set",
    email: "Email",
    memberSince: "Member since",
    servers: "Servers",
    serverCount: (joined: number, owned: number) => `${joined} ${joined === 1 ? "server" : "servers"}, ${owned} owned`,
    yourData: "Your data",
    exportText: "Download your profile, memberships, owned servers and messages as one JSON file.",
    exporting: "Exporting...",
    exportButton: "Download my data",
    exportFailed: "The export failed. Try again.",
    deleteTitle: "Delete account",
    deleteText:
      "We remove your account here and at Clerk. We delete the servers you own, with their members and messages. Your messages in other servers stay, shown as Deleted user.",
    deleteButton: "Delete account",
    irreversible: "This cannot be undone",
    keepAccount: "Keep account",
    deleting: "Deleting...",
    deleteEverything: "Delete everything",
    deleteFailed: "The account was not deleted. Try again.",
  },
  invite: {
    badTitle: "This invite does not work",
    badText: "The link is wrong, or the server it pointed to is gone. Ask the owner of the server for a new link.",
  },
  termsGate: {
    title: "Before you continue",
    lead: "TheCord asks every account to accept the terms and the privacy policy once, and again when they change.",
    changed: (version: string) =>
      `The terms have changed since you accepted them (version ${version}). Read the current ones and accept to continue.`,
    version: (version: string) => `Terms version ${version}`,
    termsPrefix: "I have read and accept the ",
    termsLink: "terms of use",
    termsBetween: " and the ",
    privacyLink: "privacy policy",
    opensInNewTab: "(opens in a new tab)",
    age: "I am at least 13 years old",
    accept: "Accept and continue",
    saving: "Saving...",
    signOut: "Sign out",
    failed: "Your acceptance was not saved. Try again.",
    stale: "The terms changed while you were reading. The page reloads with the current version.",
    dataLead: "Your data is yours whatever you decide. Download it or delete your account from here.",
  },
  server: {
    noAccessTitle: "No access",
    noAccessText: "You are not a member of this server. Ask its owner for an invite link.",
    notFoundTitle: "Server not found",
    notFoundText: "This server does not exist or was deleted.",
    eyebrow: "Server",
    restricted: "Restricted: guests read only",
    back: "All servers",
  },
  chat: {
    loading: "Loading messages...",
    emptyTitle: "No Messages Yet",
    emptyText: "Be the first to send a message in this channel!",
    topReached: "You've reached the top of this conversation",
    loadingOlder: "Loading older messages...",
    reconnecting: "Reconnecting…",
    edit: "Edit message",
    delete: "Delete message",
    confirmDelete: "Delete this message?",
    deletedUser: "Deleted user",
    sending: "Sending...",
    sent: "Sent",
    retry: "Retry",
    sendFailed: "Failed to send",
    save: "Save",
    cancel: "Cancel",
    newMessages: (n: number) => `${n} new message${n > 1 ? "s" : ""}`,
    placeholder: "Type a message...",
    messageLabel: "Message",
    send: "Send",
    hint: "Enter sends. Shift+Enter adds a line. @ mentions a member.",
    restrictedNotice: "This is a restricted server. Only Owners and Moderators can post messages.",
    debugGuestNotice: "Debug Mode: You are a GUEST in a restricted server. Posting will fail with 403.",
    messageSent: "Message sent",
    messageDeleted: "Message deleted",
    messageEdited: "Message edited",
    mentionListLabel: "Members to mention",
    mentionAnnounce: (n: number) => `${n} ${n === 1 ? "member" : "members"} to mention`,
    mentionOfYou: "Mentions you",
    reply: "Reply",
    replyingTo: (name: string) => `Replying to ${name}`,
    cancelReply: "Cancel reply",
    cancelReplyHint: "Esc cancels",
    replyQuoteLabel: (name: string, text: string) => `Reply to ${name}: ${text}. Go to the original message`,
    originalDeleted: "Original message deleted",
    findingOriginal: "Looking for the original message…",
    originalNotFound: "The original message could not be found",
    messageHint: "Press R to reply to the message in focus",
    typingOne: (name: string) => `${name} is typing…`,
    typingTwo: (a: string, b: string) => `${a} and ${b} are typing…`,
    typingSeveral: "Several people are typing…",
    edited: "(edited)",
    editedAt: (time: string) => `Edited ${time}`,
    react: "Add reaction",
    reactionLabel: (emoji: string, count: number) => `${emoji}, ${count} ${count === 1 ? "reaction" : "reactions"}`,
    reactionOthers: (n: number) => `+${n} more`,
    reactionNoPermission: "You cannot react in this server",
    pickerLabel: "Choose an emoji",
    pickerSearch: "Search emoji",
    pickerCommon: "Common",
    pickerNone: "No emoji found",
    pickerGroups: {
      faces: "Faces",
      gestures: "Hands and people",
      hearts: "Hearts",
      things: "Things",
      nature: "Nature",
      symbols: "Symbols and flags",
    },
  },
  unread: {
    channel: "Unread messages",
    mentions: (n: number) => `${n} ${n === 1 ? "mention" : "mentions"}`,
    server: "Unread messages in this server",
    serverMentions: (n: number) => `${n} ${n === 1 ? "mention" : "mentions"} in this server`,
  },
  members: {
    title: "Members",
    you: "You",
    updatingRole: "Updating role...",
    blocked: "Blocked action: we will refuse it",
    changeRole: "Change member role",
    keep: "Keep",
    remove: "Remove",
    removeName: (name: string) => `Remove ${name}`,
    removing: "Removing...",
    removeTitle: "Remove this member from the server",
    kicked: "Member kicked",
    presence: { online: "Online", idle: "Idle", offline: "Offline" },
    roleUpdated: (role: string) => `Role updated to ${role}`,
  },
  channels: {
    title: "Channels",
    add: "Add a channel",
    nameLabel: "Channel name",
    namePlaceholder: "new-channel",
    nameHint: "Lowercase letters, digits and dashes. A space becomes a dash.",
    create: "Create",
    creating: "Creating...",
    menu: (name: string) => `Options for #${name}`,
    rename: "Rename",
    moveUp: "Move up",
    moveDown: "Move down",
    renameLabel: (name: string) => `New name for #${name}`,
    save: "Save",
    cancel: "Cancel",
    delete: "Delete",
    deleting: "Deleting...",
    keep: "Keep",
    deleteName: (name: string) => `Delete #${name}`,
    onlyChannel: "A server keeps at least one channel",
    moveHint: "Alt + Up or Down moves between channels",
    emptyTitle: "No channels yet",
    emptyText: "This server has no channel to write in. Its owner can add one.",
    emptyTextOwner: "This server has no channel to write in. Add one with the + button.",
    created: "Channel created",
    renamed: "Channel renamed",
    moved: "Channel moved",
    deleted: "Channel deleted",
  },
  search: {
    label: "Search messages",
    placeholder: "Search messages",
    shortcut: "Ctrl K",
    shortcutLabel: "Press Ctrl K or / to search",
    clear: "Clear search",
    panelLabel: "Search results",
    filters: "Filters",
    author: "From",
    anyAuthor: "Anyone",
    channel: "In",
    anyChannel: "All channels",
    after: "From date",
    before: "To date",
    clearFilters: "Clear filters",
    minChars: "Type at least two characters to search.",
    searching: "Searching…",
    none: "No messages found.",
    noneHint: "Try fewer words, or remove a filter.",
    count: (n: number, more: boolean) => (more ? `${n}+ results` : `${n} ${n === 1 ? "result" : "results"}`),
    loadMore: "Show more",
    loadingMore: "Loading…",
    failed: "The search failed.",
    retry: "Try again",
    close: "Close search",
    viewingOlder: "You are reading older messages in this channel.",
    jumpToLatest: "Jump to the latest",
  },
  debug: {
    toggle: "Show blocked actions",
    toggleHint: "Buttons your role does not allow appear, and we refuse them.",
    active: "Debug Mode Active",
    waiting: "Waiting for API calls... Try posting a message, deleting, or managing members.",
  },
  privacy: privacyEn,
  terms: termsEn,
  guidelines: guidelinesEn,
  report: reportEn,
  accessibility: accessibilityEn,
};

export type Dict = typeof en;

/** English is the source; the Swedish dictionary has to match its shape, so a missing string fails the type check. */
const sv: Dict = {
  htmlLang: "sv",
  dateLocale: "sv-SE",
  meta: { description: "Håll kontakten med dina kretsar" },
  common: {
    cancel: "Avbryt",
    yes: "Ja",
    no: "Nej",
    yourServers: "Dina servrar",
    unknownError: "Okänt fel",
    roles: { OWNER: "Ägare", MODERATOR: "Moderator", GUEST: "Gäst" },
    rolesPlural: { OWNER: "Ägare", MODERATOR: "Moderatorer", GUEST: "Gäster" },
  },
  header: {
    servers: "Servrar",
    settings: "Inställningar",
    mainNav: "Huvudmeny",
    signIn: "Logga in",
    demoUser: "Demoanvändare",
    demoSignedOut: "Utloggad",
  },
  footer: { builtBy: "Byggd av", about: "Om TheCord", source: "Källkod på GitHub", privacy: "Integritetspolicy", terms: "Användarvillkor", guidelines: "Riktlinjer", report: "Rapportera ett problem", accessibility: "Tillgänglighet" },
  notFound: {
    title: "Sidan hittades inte",
    text: "Adressen är fel, eller så har sidan tagits bort.",
    back: "Tillbaka till start",
  },
  landing: {
    title: "Chattservrar för slutna grupper",
    lead: "Skapa en server, dela dess inbjudningslänk och prata. Ägare, moderatorer och gäster får var och en de behörigheter som deras roll ger.",
    continue: "Öppna dina servrar",
    openDemo: "Öppna demon",
    google: "Fortsätt med Google",
    refused: "Du är inloggad, men inloggningen kunde inte kopplas till ett konto här. Logga ut och försök igen, eller skriv till contact@konradsystems.se om det fortsätter.",
    signOut: "Logga ut",
    note: "Vi har byggt det här som ett portföljprojekt. Du kan exportera eller radera allt du skapar under Inställningar.",
    consent: "Genom att logga in godkänner du [villkoren](terms) och [integritetspolicyn](privacy).",
    tableCaption: "Vem får göra vad",
    tableAction: "Åtgärd",
    abilities: [
      { action: "Skriva i en server som är skrivskyddad för gäster", allowed: [true, true, false] },
      { action: "Radera sina egna meddelanden", allowed: [true, true, true] },
      { action: "Radera meddelanden från gäster och moderatorer", allowed: [true, true, false] },
      { action: "Ta bort en gäst", allowed: [true, true, false] },
      { action: "Ta bort en moderator", allowed: [true, false, false] },
      { action: "Ändra någons roll", allowed: [true, false, false] },
      { action: "Radera servern", allowed: [true, false, false] },
    ],
    howTitle: "Så fungerar det",
    steps: [
      {
        title: "Skapa en server",
        text: "Ge den ett namn. Gör den skrivskyddad för gäster när bara ägare och moderatorer ska skriva.",
      },
      {
        title: "Bjud in folk",
        text: "Varje server har en egen inbjudningslänk. Den som öppnar den loggar in och går med som gäst.",
      },
      {
        title: "Utse moderatorer",
        text: "Ägare gör gäster till moderatorer. Vi kontrollerar rollen vid varje anrop, oavsett vad sidan visar.",
      },
    ],
    whereTitle: "Var vi kör tjänsten",
    where:
      "Vi kör TheCord i en container med en egen PostgreSQL-databas på en server. Inloggningen är det enda anrop vi gör till en extern tjänst, och den tjänsten är Clerk.",
  },
  servers: {
    title: "Servrar",
    lede: "Öppna en server för att chatta, eller kopiera dess inbjudningslänk för att bjuda in någon.",
    create: "Skapa server",
    emptyTitle: "Inga servrar ännu",
    emptyText: "Skapa en och dela sedan dess inbjudningslänk. Den som öppnar länken går med som gäst.",
    createFirst: "Skapa din första server",
    joinWithInvite: "Gå med via inbjudan",
    welcome: (name) => `Välkommen, ${name}`,
    welcomeLede: "Hos oss på TheCord sker allt i slutna grupper. Du är inte med i någon än: starta en egen, eller gå med i en du blivit inbjuden till.",
    startTitle: "Starta en server",
    startText: "Du blir dess ägare. Välj vem som får skriva och dela sedan inbjudningslänken med dem som hör hemma där.",
    joinTitle: "Gå med via inbjudan",
    joinText: "Klistra in länken eller koden du fått. Du går med som gäst.",
    joinLabel: "Inbjudningslänk eller kod",
    joinPlaceholder: "Klistra in här",
    join: "Gå med",
    joinInvalid: "Det här ser inte ut som en inbjudan. Klistra in hela länken, eller koden i dess slut.",
    rolesLink: "Se vem som får göra vad",
    noMessages: "Inga meddelanden ännu",
    members: (n) => `${n} ${n === 1 ? "medlem" : "medlemmar"}`,
    guestsReadOnly: "Gäster kan bara läsa",
    guestsReadOnlyIn: (name) => `Gäster kan bara läsa i ${name}`,
    confirmDelete: (name) => `Radera ${name}? Dess medlemmar och meddelanden raderas med den.`,
    keep: "Behåll den",
    deleteServer: "Radera server",
    delete: "Radera",
    copyLink: "Kopiera inbjudningslänk",
    linkCopied: "Länk kopierad",
    open: "Öppna",
    createTitle: "Skapa en server",
    name: "Namn",
    namePlaceholder: "Designgranskning",
    typeLegend: "Vem får skriva?",
    typeOpen: "Alla",
    typeOpenText: "Gäster, moderatorer och ägare får alla skriva.",
    typeRestricted: "Gäster kan bara läsa",
    typeRestrictedText: "Bara ägare och moderatorer skriver. Gäster läser.",
    creating: "Skapar...",
  },
  settings: {
    title: "Inställningar",
    account: "Konto",
    name: "Namn",
    notSet: "Inte angivet",
    email: "E-post",
    memberSince: "Medlem sedan",
    servers: "Servrar",
    serverCount: (joined, owned) => `${joined} ${joined === 1 ? "server" : "servrar"}, ${owned} ${owned === 1 ? "ägd" : "ägda"}`,
    yourData: "Dina uppgifter",
    exportText: "Ladda ned din profil, dina medlemskap, dina egna servrar och dina meddelanden som en JSON-fil.",
    exporting: "Exporterar...",
    exportButton: "Ladda ned mina uppgifter",
    exportFailed: "Exporten misslyckades. Försök igen.",
    deleteTitle: "Radera konto",
    deleteText:
      "Vi tar bort ditt konto här och hos Clerk. Servrar du äger raderar vi tillsammans med deras medlemmar och meddelanden. Dina meddelanden i andra servrar finns kvar och visas som Raderad användare.",
    deleteButton: "Radera konto",
    irreversible: "Det här går inte att ångra",
    keepAccount: "Behåll kontot",
    deleting: "Raderar...",
    deleteEverything: "Radera allt",
    deleteFailed: "Kontot raderades inte. Försök igen.",
  },
  invite: {
    badTitle: "Inbjudan fungerar inte",
    badText: "Länken är fel, eller så finns servern den pekade på inte längre. Be serverns ägare om en ny länk.",
  },
  termsGate: {
    title: "Innan du fortsätter",
    lead: "TheCord ber varje konto godkänna användarvillkoren och integritetspolicyn en gång, och på nytt när de ändras.",
    changed: (version: string) =>
      `Villkoren har ändrats sedan du godkände dem (version ${version}). Läs de nya och godkänn för att fortsätta.`,
    version: (version: string) => `Villkorens version ${version}`,
    termsPrefix: "Jag har läst och godkänner ",
    termsLink: "användarvillkoren",
    termsBetween: " och ",
    privacyLink: "integritetspolicyn",
    opensInNewTab: "(öppnas i en ny flik)",
    age: "Jag har fyllt 13 år",
    accept: "Godkänn och fortsätt",
    saving: "Sparar...",
    signOut: "Logga ut",
    failed: "Ditt godkännande sparades inte. Försök igen.",
    stale: "Villkoren ändrades medan du läste. Sidan laddas om med den nya versionen.",
    dataLead: "Dina uppgifter är dina oavsett vad du väljer. Härifrån kan du hämta dem eller radera kontot.",
  },
  server: {
    noAccessTitle: "Ingen åtkomst",
    noAccessText: "Du är inte medlem i den här servern. Be dess ägare om en inbjudningslänk.",
    notFoundTitle: "Servern hittades inte",
    notFoundText: "Servern finns inte eller har raderats.",
    eyebrow: "Server",
    restricted: "Begränsad: gäster kan bara läsa",
    back: "Alla servrar",
  },
  chat: {
    loading: "Laddar meddelanden...",
    emptyTitle: "Inga meddelanden ännu",
    emptyText: "Skriv det första meddelandet i den här kanalen!",
    topReached: "Du har nått början av konversationen",
    loadingOlder: "Laddar äldre meddelanden...",
    reconnecting: "Återansluter…",
    edit: "Redigera meddelande",
    delete: "Radera meddelande",
    confirmDelete: "Radera det här meddelandet?",
    deletedUser: "Raderad användare",
    sending: "Skickar...",
    sent: "Skickat",
    retry: "Försök igen",
    sendFailed: "Kunde inte skickas",
    save: "Spara",
    cancel: "Avbryt",
    newMessages: (n) => `${n} ${n > 1 ? "nya meddelanden" : "nytt meddelande"}`,
    placeholder: "Skriv ett meddelande...",
    messageLabel: "Meddelande",
    send: "Skicka",
    hint: "Enter skickar. Skift+Enter lägger till en rad. @ nämner en medlem.",
    restrictedNotice: "Den här servern är begränsad. Bara ägare och moderatorer kan skriva meddelanden.",
    debugGuestNotice: "Felsökningsläge: Du är gäst i en begränsad server. Att skriva misslyckas med 403.",
    messageSent: "Meddelandet skickades",
    messageDeleted: "Meddelandet raderades",
    messageEdited: "Meddelandet redigerades",
    mentionListLabel: "Medlemmar att nämna",
    mentionAnnounce: (n) => `${n} ${n === 1 ? "medlem" : "medlemmar"} att nämna`,
    mentionOfYou: "Nämner dig",
    reply: "Svara",
    replyingTo: (name) => `Svarar ${name}`,
    cancelReply: "Avbryt svar",
    cancelReplyHint: "Esc avbryter",
    replyQuoteLabel: (name, text) => `Svar till ${name}: ${text}. Gå till originalmeddelandet`,
    originalDeleted: "Originalmeddelandet raderades",
    findingOriginal: "Letar efter originalmeddelandet…",
    originalNotFound: "Originalmeddelandet hittades inte",
    messageHint: "Tryck R för att svara på meddelandet i fokus",
    typingOne: (name) => `${name} skriver…`,
    typingTwo: (a, b) => `${a} och ${b} skriver…`,
    typingSeveral: "Flera personer skriver…",
    edited: "(redigerad)",
    editedAt: (time) => `Redigerad ${time}`,
    react: "Lägg till reaktion",
    reactionLabel: (emoji, count) => `${emoji}, ${count} ${count === 1 ? "reaktion" : "reaktioner"}`,
    reactionOthers: (n) => `+${n} till`,
    reactionNoPermission: "Du kan inte reagera i den här servern",
    pickerLabel: "Välj en emoji",
    pickerSearch: "Sök emoji",
    pickerCommon: "Vanliga",
    pickerNone: "Ingen emoji hittades",
    pickerGroups: {
      faces: "Ansikten",
      gestures: "Händer och personer",
      hearts: "Hjärtan",
      things: "Saker",
      nature: "Natur",
      symbols: "Symboler och flaggor",
    },
  },
  unread: {
    channel: "Olästa meddelanden",
    mentions: (n) => `${n} ${n === 1 ? "omnämnande" : "omnämnanden"}`,
    server: "Olästa meddelanden i servern",
    serverMentions: (n) => `${n} ${n === 1 ? "omnämnande" : "omnämnanden"} i servern`,
  },
  members: {
    title: "Medlemmar",
    you: "Du",
    updatingRole: "Uppdaterar roll...",
    blocked: "Blockerad åtgärd: vi nekar den",
    changeRole: "Ändra medlemmens roll",
    keep: "Behåll",
    remove: "Ta bort",
    removeName: (name) => `Ta bort ${name}`,
    removing: "Tar bort...",
    removeTitle: "Ta bort medlemmen från servern",
    kicked: "Medlemmen togs bort",
    presence: { online: "Ansluten", idle: "Inaktiv", offline: "Frånkopplad" },
    roleUpdated: (role) => `Rollen ändrades till ${role}`,
  },
  channels: {
    title: "Kanaler",
    add: "Lägg till en kanal",
    nameLabel: "Kanalnamn",
    namePlaceholder: "ny-kanal",
    nameHint: "Små bokstäver, siffror och bindestreck. Ett mellanslag blir ett bindestreck.",
    create: "Skapa",
    creating: "Skapar...",
    menu: (name) => `Alternativ för #${name}`,
    rename: "Byt namn",
    moveUp: "Flytta upp",
    moveDown: "Flytta ner",
    renameLabel: (name) => `Nytt namn för #${name}`,
    save: "Spara",
    cancel: "Avbryt",
    delete: "Radera",
    deleting: "Raderar...",
    keep: "Behåll",
    deleteName: (name) => `Radera #${name}`,
    onlyChannel: "En server har alltid minst en kanal",
    moveHint: "Alt + uppåt eller nedåt flyttar mellan kanaler",
    emptyTitle: "Inga kanaler ännu",
    emptyText: "Den här servern har ingen kanal att skriva i. Dess ägare kan lägga till en.",
    emptyTextOwner: "Den här servern har ingen kanal att skriva i. Lägg till en med plusknappen.",
    created: "Kanalen skapades",
    renamed: "Kanalen bytte namn",
    moved: "Kanalen flyttades",
    deleted: "Kanalen raderades",
  },
  search: {
    label: "Sök i meddelanden",
    placeholder: "Sök i meddelanden",
    shortcut: "Ctrl K",
    shortcutLabel: "Tryck Ctrl K eller / för att söka",
    clear: "Rensa sökningen",
    panelLabel: "Sökresultat",
    filters: "Filter",
    author: "Avsändare",
    anyAuthor: "Alla",
    channel: "Kanal",
    anyChannel: "Alla kanaler",
    after: "Från och med",
    before: "Till och med",
    clearFilters: "Rensa filter",
    minChars: "Skriv minst två tecken för att söka.",
    searching: "Söker…",
    none: "Inga meddelanden hittades.",
    noneHint: "Prova färre ord eller ta bort ett filter.",
    count: (n: number, more: boolean) => (more ? `${n}+ träffar` : `${n} ${n === 1 ? "träff" : "träffar"}`),
    loadMore: "Visa fler",
    loadingMore: "Laddar…",
    failed: "Sökningen misslyckades.",
    retry: "Försök igen",
    close: "Stäng sökningen",
    viewingOlder: "Du läser äldre meddelanden i den här kanalen.",
    jumpToLatest: "Hoppa till det senaste",
  },
  debug: {
    toggle: "Visa blockerade åtgärder",
    toggleHint: "Knappar som din roll inte tillåter visas, och vi nekar dem.",
    active: "Felsökningsläge aktivt",
    waiting: "Väntar på API-anrop... Prova att skicka ett meddelande, radera eller hantera medlemmar.",
  },
  privacy: privacySv,
  terms: termsSv,
  guidelines: guidelinesSv,
  report: reportSv,
  accessibility: accessibilitySv,
};

export const dictionary: Record<Lang, Dict> = { en, sv };

/**
 * The server and the validation schemas answer in English. In the Swedish interface each known answer is shown
 * in Swedish; an answer that is not listed is shown as it came.
 */
const svErrors: Record<string, string> = {
  Unauthorized: "Du är inte inloggad",
  "Unauthorized: No valid session": "Du är inte inloggad: ingen giltig session",
  "Forbidden: You are not a member of this server": "Förbjudet: du är inte medlem i den här servern",
  "You are not a member of this server": "Du är inte medlem i den här servern",
  "Forbidden: Only the server owner can edit settings": "Förbjudet: bara serverns ägare kan ändra inställningarna",
  "Forbidden: Only the server owner can delete the server": "Förbjudet: bara serverns ägare kan radera servern",
  "Forbidden: Only the server owner can change roles": "Förbjudet: bara serverns ägare kan ändra roller",
  "Forbidden: You do not have permission to kick this member": "Förbjudet: du har inte behörighet att ta bort den här medlemmen",
  "Forbidden: You do not have permission to delete this message": "Förbjudet: du har inte behörighet att radera det här meddelandet",
  "Forbidden: You can only edit your own messages": "Förbjudet: du kan bara redigera dina egna meddelanden",
  "You do not have permission to post in this server": "Du har inte behörighet att skriva i den här servern",
  "Cannot change the role of the server owner": "Serverägarens roll går inte att ändra",
  "Forbidden: Only the server owner can create channels": "Förbjudet: bara serverns ägare kan skapa kanaler",
  "Forbidden: Only the server owner can rename channels": "Förbjudet: bara serverns ägare kan byta namn på kanaler",
  "Forbidden: Only the server owner can reorder channels": "Förbjudet: bara serverns ägare kan ändra kanalernas ordning",
  "Forbidden: Only the server owner can delete channels": "Förbjudet: bara serverns ägare kan radera kanaler",
  "Channel not found": "Kanalen hittades inte",
  "Too many typing signals": "För många skrivsignaler",
  "Invalid tab": "Ogiltig flik",
  "A channel with that name already exists": "Det finns redan en kanal med det namnet",
  "A server must keep at least one channel": "En server måste ha minst en kanal",
  "Member not found": "Medlemmen hittades inte",
  "Member does not belong to this server": "Medlemmen tillhör inte den här servern",
  "Server not found": "Servern hittades inte",
  "User not found": "Användaren hittades inte",
  "Invalid request body": "Ogiltig begäran",
  "Invalid input": "Ogiltiga uppgifter",
  "Internal server error": "Internt serverfel",
  "Duplicate clientId with different content/sequence": "Samma klient-ID finns redan med annat innehåll eller annan ordning",
  "Client clock skew too large. Please sync your system clock.": "Klockan på din enhet går för mycket fel. Ställ in den rätt.",
  "Server name must be at least 3 characters": "Servernamnet måste vara minst 3 tecken",
  "Server name must be 100 characters or less": "Servernamnet får vara högst 100 tecken",
  "At least one field must be provided": "Minst ett fält måste fyllas i",
  "Channel name cannot be empty": "Kanalnamnet får inte vara tomt",
  "Channel name must be 32 characters or less": "Kanalnamnet får vara högst 32 tecken",
  "Channel name may only use lowercase letters, digits and dashes": "Kanalnamnet får bara ha små bokstäver (också å, ä och ö), siffror och bindestreck",
  "Position must be a whole number": "Platsen måste vara ett heltal",
  "Position must be 0 or more": "Platsen måste vara 0 eller mer",
  "Message cannot be empty": "Meddelandet får inte vara tomt",
  "Message not found": "Meddelandet hittades inte",
  "Invalid date": "Ogiltigt datum",
  "Invalid cursor": "Ogiltig sidmarkering",
  "Message cannot exceed 2000 characters": "Meddelandet får inte vara längre än 2000 tecken",
  "Invalid client ID format": "Klient-ID:t har fel format",
  "Invalid timestamp format": "Tidsstämpeln har fel format",
  "Sequence must be >= 1": "Sekvensen måste vara minst 1",
  "Role must be MODERATOR or GUEST": "Rollen måste vara MODERATOR eller GUEST",
  "Failed to create server": "Servern kunde inte skapas",
  "Failed to update server": "Servern kunde inte uppdateras",
  "Failed to delete server": "Servern kunde inte raderas",
  "Failed to create channel": "Kanalen kunde inte skapas",
  "Failed to rename channel": "Kanalen kunde inte byta namn",
  "Failed to move channel": "Kanalen kunde inte flyttas",
  "Failed to delete channel": "Kanalen kunde inte raderas",
  "Failed to update role": "Rollen kunde inte ändras",
  "Failed to update member role": "Rollen kunde inte ändras",
  "Failed to kick member": "Medlemmen kunde inte tas bort",
  "Failed to send message": "Meddelandet kunde inte skickas",
  "Failed to delete message": "Meddelandet kunde inte raderas",
  "Failed to edit message": "Meddelandet kunde inte redigeras",
  "You can only reply to a message in the same channel": "Du kan bara svara på ett meddelande i samma kanal",
  "A reaction must be a single emoji": "En reaktion måste vara en enda emoji",
  "A message holds at most 20 different reactions": "Ett meddelande kan ha högst 20 olika reaktioner",
  "Failed to add reaction": "Reaktionen kunde inte läggas till",
  "Failed to remove reaction": "Reaktionen kunde inte tas bort",
  "Unknown error": "Okänt fel",
  "You must accept the terms and the privacy policy": "Du måste godkänna användarvillkoren och integritetspolicyn",
  "You must confirm that you are at least 13 years old": "Du måste bekräfta att du har fyllt 13 år",
  "Terms version is required": "Villkorens version saknas",
  "The terms have changed. Reload to read the current version.": "Villkoren har ändrats. Ladda om sidan för att läsa den nya versionen.",
  "Failed to record acceptance": "Godkännandet kunde inte sparas",
  terms_required: "Du måste godkänna villkoren för att fortsätta",
};

export function translateError(lang: Lang, message: string): string {
  return lang === "sv" ? (svErrors[message] ?? message) : message;
}

/** The text of a page in its language, for a server component: the language comes from the page's address. */
export function getT(lang: Lang): { lang: Lang; t: Dict; err: (message: string) => string } {
  return { lang, t: dictionary[lang], err: (message) => translateError(lang, message) };
}
