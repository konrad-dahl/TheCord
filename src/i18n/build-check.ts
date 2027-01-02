import type { Lang } from "./dictionary";

/**
 * The words of the public page that says how the chat's code is checked (/en/code-check, /kodkontroll), of the page the server
 * shows when it has stopped the chat client, and of the link in the signed build's panel. They live in one file of their own
 * because the stop page is written by the proxy, which has no React around it. Written for a person who is no developer: one idea to
 * a paragraph, and nothing promised that the code does not do (docs/build-verification.md, "The outside check").
 */
export type CodeCheckText = {
  title: string;
  description: string;
  lead: string;
  footerLink: string;
  stripLink: string;
  facts: {
    title: string;
    address: string;
    commit: string;
    build: string;
    buildTime: (iso: string) => string;
    fingerprint: string;
    keyFingerprint: string;
    serverLook: string;
    look: { ok: string; pending: string; stopped: string; off: string; unknown: string };
    noBuild: string;
    writtenByServer: string;
  };
  outside: {
    title: string;
    loading: string;
    ok: (when: string) => string;
    bad: (when: string) => string;
    unreadable: string;
    link: string;
    how: string;
    ago: (minutes: number) => string;
    justNow: string;
  };
  sections: { title: string; paragraphs: string[]; code?: string }[];
  links: { key: string; guide: string; runs: string };
  stopped: {
    title: string;
    paragraphs: string[];
    found: string;
    why: Record<string, string>;
    more: string;
  };
};

/** `2026-12-25T12:30:40Z` as a person reads it, in the one time zone that is the same for every reader. */
const readableTime = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const en: CodeCheckText = {
  title: "How the chat's code is checked",
  description: "The chat runs in your browser, with code your browser fetches from our server. This page says how anyone can check that the code is the one TheCord's owner signed, who checks it from outside, and what the check cannot do.",
  lead: "The chat runs in your browser, and your browser fetches the chat's code from our server each time. This page says how that code is checked, by whom, and what the check cannot do.",
  footerLink: "How the chat's code is checked",
  stripLink: "How this is checked",
  facts: {
    title: "The chat right now",
    address: "The address the chat's code comes from",
    commit: "Commit",
    build: "Build",
    buildTime: (iso) => `made ${readableTime(iso)}`,
    fingerprint: "Fingerprint of the build (SHA-256 of its list of files)",
    keyFingerprint: "Fingerprint of the owner's key (SHA-384)",
    serverLook: "The server's own last look",
    look: {
      ok: "The files match the signed list.",
      pending: "The files match the list of this build, which has no signature yet. This should last only a moment, just as a new version goes live.",
      stopped: "The files do not match, and the chat is stopped.",
      off: "The server's own check is not running here.",
      unknown: "The server has not looked yet.",
    },
    noBuild: "This server has no signed build to show.",
    writtenByServer: "These lines are written by our server. The check that counts is made by a computer at GitHub, outside it, as the sections below explain.",
  },
  outside: {
    title: "Last check from outside",
    loading: "Reading GitHub…",
    ok: (when) => `${when}: no difference found.`,
    bad: (when) => `${when}: the check failed. Open the run to see why.`,
    unreadable: "Your browser could not read GitHub just now. Open the link to see the checks yourself.",
    link: "All the outside checks, on GitHub",
    how: "This line is read by your own browser straight from GitHub. Our server does not write it.",
    ago: (minutes) => (minutes === 1 ? "1 minute ago" : minutes < 120 ? `${minutes} minutes ago` : `${Math.round(minutes / 60)} hours ago`),
    justNow: "Just now",
  },
  sections: [
    {
      title: "What is checked",
      paragraphs: [
        "Every version of the chat has a list of all its files, with a fingerprint for each one. A fingerprint is a short code that changes if even one byte of the file changes.",
        "The list is signed with the owner's private key, which is kept at GitHub and not on our server. The signature is also written into a public log run by Sigstore, where later changes show.",
      ],
    },
    {
      title: "Who checks it from outside",
      paragraphs: [
        "On a schedule, a computer at GitHub, which is not our server, fetches the chat's files from the address above the way a few different browsers would. It compares every file with the signed list.",
        "It takes the owner's public key from the project page at GitHub and never from our server, so the server cannot hand it a key of its own.",
        "It also raises the alarm when an old signed version is served again, when the signature is missing or does not fit the version, and when a new version stays unsigned for more than 15 minutes.",
        "If something differs, the owner's phone rings once, and once more when it is over. A second computer outside our server makes the same comparison every five minutes and rings the same phone. The owner can log in to that computer, so the check at GitHub counts for more. Nothing rings if the check at GitHub goes quiet; the top of this page says when it last ran.",
      ],
    },
    {
      title: "The server checks itself too",
      paragraphs: [
        "When it starts, and then every minute, our server compares the chat's files with the signed list. If one byte differs, it stops handing out the chat and shows a page that says so.",
        "Sign-in, this site and everything already stored stay up. The chat comes back by itself when the files match again.",
      ],
    },
    {
      title: "Just after a new version",
      paragraphs: [
        "Before our server is asked to run a new version, computers at GitHub build it twice from the public source. It is signed only if both builds are the same. The signature may reach the server a little after the new version does. During that time the chat keeps running and nobody is alarmed.",
        "The limit is 15 minutes. If the signature has not arrived by then, the server stops the chat and the outside check raises the alarm.",
      ],
    },
    {
      title: "How you check it yourself",
      paragraphs: [
        "First take the owner's public key from the project page at GitHub, with the link below, and never from this site. The fingerprint printed above is for comparing.",
        "Then, with Node.js and a copy of the project, run this command. It fetches the chat's files from the address above, checks the signature against the key you took from GitHub, checks the public log, and compares every file with the signed list.",
      ],
      code: "node scripts/verify-manifest.mjs --origin https://chat.thecord.konradsystems.se --key <the key from GitHub>",
    },
    {
      title: "What this cannot do",
      paragraphs: [
        "Someone who has full control of our server can switch off the server's own stop. Then only the check at GitHub is left. Our server asks GitHub for it twice an hour, and whoever controls the server can stop asking. After that GitHub starts it by its own schedule, a few times a day with hours in between.",
        "Someone who has full control of the server can also send one person altered code between two checks, or send it only to visitors who are not GitHub's computer. The check asks the way different browsers do, but it cannot copy everything a real person's browser shows, so a server that works hard to hide can stay out of sight.",
        "The check finds out someone who changes files on our server, but not someone who has also taken over the owner's GitHub account, because the signing key is kept there. A version signed that way would still be in the public log for anyone to see.",
        "The check shows that the code you get is the code the owner signed, and that this code is in a public log. It does not show that the code is free of mistakes. The code is open at GitHub so that others can read it.",
        "Your browser trusts our server the first time it opens the chat. The checks here protect the visits after that.",
        "Our server can also tell your browser to delete what the chat saved in it, including the version you were given. The browser does that at once, and the chat cannot stop it. Your next visit then counts as your first, and is not checked against that version. If the chat says that what it saved was cleared, and you did not clear it yourself, do not enter anything.",
        "If GitHub itself cannot be reached, the outside check cannot run for that time.",
      ],
    },
  ],
  links: { key: "The owner's key at GitHub", guide: "The full guide to verifying the build", runs: "All the outside checks, on GitHub" },
  stopped: {
    title: "The chat is paused",
    paragraphs: [
      "TheCord found that the files the chat runs from do not match the version its owner signed. So the server is not handing out the chat right now, to make sure nobody reads or writes in a version that may have been changed.",
      "Everything that was already sent is kept, and the rest of TheCord is up. Nothing you wrote is lost. If you have the chat open in another tab, leave that tab as it is: text you have not sent yet stays there.",
      "This page looks again every minute, and the chat comes back by itself when the files match again.",
    ],
    found: "What was found",
    why: {
      files_differ: "one or more files differ from the signed list",
      signature_invalid: "the signature does not fit this version",
      not_in_log: "this version is not in the public log",
      unsigned_too_long: "this version has had no signature for too long",
      transition_too_long: "the published list does not belong to this version",
      manifest_missing: "the signed list could not be found",
      manifest_unreadable: "the signed list could not be read",
    },
    more: "How the chat's code is checked",
  },
};

const sv: CodeCheckText = {
  title: "Så kontrolleras chattens kod",
  description: "Chatten körs i din webbläsare, med kod som webbläsaren hämtar från vår server. Den här sidan säger hur vem som helst kan kontrollera att koden är den TheCords ägare har signerat, vem som kontrollerar den utifrån och vad kontrollen inte kan göra.",
  lead: "Chatten körs i din webbläsare, och webbläsaren hämtar chattens kod från vår server varje gång. Den här sidan säger hur koden kontrolleras, av vem och vad kontrollen inte kan göra.",
  footerLink: "Så kontrolleras chattens kod",
  stripLink: "Så kontrolleras det här",
  facts: {
    title: "Chatten just nu",
    address: "Adressen chattens kod hämtas från",
    commit: "Commit",
    build: "Version",
    buildTime: (iso) => `gjord ${readableTime(iso)}`,
    fingerprint: "Versionens fingeravtryck (SHA-256 av dess fillista)",
    keyFingerprint: "Ägarnyckelns fingeravtryck (SHA-384)",
    serverLook: "Serverns egen senaste kontroll",
    look: {
      ok: "Filerna stämmer med den signerade listan.",
      pending: "Filerna stämmer med den här versionens lista, som ännu saknar signatur. Det ska bara vara en kort stund, just när en ny version går live.",
      stopped: "Filerna stämmer inte, och chatten är stoppad.",
      off: "Serverns egen kontroll körs inte här.",
      unknown: "Servern har inte hunnit titta än.",
    },
    noBuild: "Den här servern har ingen signerad version att visa.",
    writtenByServer: "De här raderna skrivs av vår server. Kontrollen som räknas görs av en dator hos GitHub, utanför servern, som avsnitten nedan förklarar.",
  },
  outside: {
    title: "Senaste kontroll utifrån",
    loading: "Läser från GitHub…",
    ok: (when) => `${when}: ingen skillnad hittades.`,
    bad: (when) => `${when}: kontrollen misslyckades. Öppna körningen för att se varför.`,
    unreadable: "Din webbläsare kunde inte läsa GitHub just nu. Öppna länken för att se kontrollerna själv.",
    link: "Alla kontroller utifrån, på GitHub",
    how: "Den här raden läser din egen webbläsare direkt från GitHub. Vår server skriver den inte.",
    ago: (minutes) => (minutes === 1 ? "För 1 minut sedan" : minutes < 120 ? `För ${minutes} minuter sedan` : `För ${Math.round(minutes / 60)} timmar sedan`),
    justNow: "Alldeles nyss",
  },
  sections: [
    {
      title: "Vad som kontrolleras",
      paragraphs: [
        "Varje version av chatten har en lista över alla sina filer, med ett fingeravtryck för varje fil. Ett fingeravtryck är en kort kod som ändras om så lite som en enda byte i filen ändras.",
        "Listan är signerad med ägarens privata nyckel, som förvaras hos GitHub och inte på vår server. Signaturen skrivs också in i en öppen logg som Sigstore driver och där ändringar i efterhand syns.",
      ],
    },
    {
      title: "Vem som kontrollerar utifrån",
      paragraphs: [
        "Enligt ett schema hämtar en dator hos GitHub, som inte är vår server, chattens filer från adressen ovan, på det sätt några olika webbläsare gör. Den jämför varje fil med den signerade listan.",
        "Den tar ägarens publika nyckel från projektets sida hos GitHub och aldrig från vår server, så servern kan inte ge den en egen nyckel.",
        "Den slår också larm när en gammal signerad version serveras igen, när signaturen saknas eller inte hör till versionen, och när en ny version förblir osignerad i mer än 15 minuter.",
        "Om något skiljer sig ringer ägarens telefon en gång, och en gång till när det är över. En andra dator utanför vår server gör samma jämförelse var femte minut och ringer samma telefon. Ägaren kan logga in på den datorn, så kontrollen hos GitHub väger tyngre. Inget ringer om kontrollen hos GitHub tystnar; överst på sidan står när den senast kördes.",
      ],
    },
    {
      title: "Servern kontrollerar sig själv också",
      paragraphs: [
        "När servern startar, och sedan varje minut, jämför den chattens filer med den signerade listan. Skiljer sig en enda byte slutar den dela ut chatten och visar en sida som säger det.",
        "Inloggningen, den här webbplatsen och allt som redan är sparat fungerar som vanligt. Chatten kommer tillbaka av sig själv när filerna stämmer igen.",
      ],
    },
    {
      title: "Strax efter en ny version",
      paragraphs: [
        "Innan vår server ombeds köra en ny version bygger datorer hos GitHub den två gånger från den offentliga källkoden. Den signeras bara om båda byggena blir likadana. Signaturen kan nå servern en kort stund efter den nya versionen. Under tiden fortsätter chatten att köra och ingen larmas.",
        "Gränsen är 15 minuter. Har signaturen inte kommit då stoppar servern chatten och kontrollen utifrån slår larm.",
      ],
    },
    {
      title: "Så kontrollerar du själv",
      paragraphs: [
        "Ta först ägarens publika nyckel från projektets sida hos GitHub, med länken nedan, och aldrig från den här webbplatsen. Fingeravtrycket som står ovan är till för att jämföra med.",
        "Kör sedan det här kommandot, med Node.js och en kopia av projektet. Det hämtar chattens filer från adressen ovan, kontrollerar signaturen mot nyckeln du tog från GitHub, kontrollerar den öppna loggen och jämför varje fil med den signerade listan.",
      ],
      code: "node scripts/verify-manifest.mjs --origin https://chat.thecord.konradsystems.se --key <nyckeln från GitHub>",
    },
    {
      title: "Vad det här inte kan göra",
      paragraphs: [
        "Den som har full kontroll över vår server kan stänga av serverns egen stoppfunktion. Då återstår kontrollen hos GitHub. Vår server ber GitHub om den två gånger i timmen, och den som styr servern kan sluta be. Då startar GitHub den enligt sitt eget schema, några gånger om dagen med timmar emellan.",
        "Den som har full kontroll över servern kan också skicka ändrad kod till en enda person mellan två kontroller, eller skicka den bara till besökare som inte är GitHubs dator. Kontrollen frågar på olika webbläsares sätt men kan inte kopiera allt en riktig webbläsare visar, så en server som anstränger sig för att gömma sig kan förbli osynlig.",
        "Kontrollen avslöjar den som ändrar filer på vår server, men inte den som också har tagit över ägarens konto hos GitHub, eftersom signeringsnyckeln förvaras där. En version som signerats så syns ändå för alla i den öppna loggen.",
        "Kontrollen visar att koden du får är den ägaren har signerat och att koden finns i en öppen logg. Den visar inte att koden är fri från fel. Koden är öppen hos GitHub så att andra kan läsa den.",
        "Din webbläsare litar på vår server första gången den öppnar chatten. Kontrollerna här skyddar besöken efter det.",
        "Vår server kan också säga åt webbläsaren att radera det chatten har sparat i den, även versionen du fick. Webbläsaren gör det direkt och chatten kan inte hindra det. Nästa besök räknas då som ditt första och kontrolleras inte mot den versionen. Säger chatten att det sparade har raderats, och du inte har raderat det själv, skriv inte in något.",
        "Går det inte att nå GitHub kan kontrollen utifrån inte köra under den tiden.",
      ],
    },
  ],
  links: { key: "Ägarens nyckel hos GitHub", guide: "Hela guiden för att verifiera versionen", runs: "Alla kontroller utifrån, på GitHub" },
  stopped: {
    title: "Chatten är pausad",
    paragraphs: [
      "TheCord upptäckte att filerna chatten körs från inte stämmer med den version som ägaren har signerat. Därför delar servern inte ut chatten just nu, så att ingen läser eller skriver i en version som kan ha ändrats.",
      "Allt som redan är skickat finns kvar, och resten av TheCord fungerar. Inget du skrivit går förlorat. Har du chatten öppen i en annan flik, låt den fliken vara: text du inte hunnit skicka ligger kvar där.",
      "Den här sidan tittar igen varje minut, och chatten kommer tillbaka av sig själv när filerna stämmer igen.",
    ],
    found: "Vad som hittades",
    why: {
      files_differ: "en eller flera filer skiljer sig från den signerade listan",
      signature_invalid: "signaturen hör inte till den här versionen",
      not_in_log: "den här versionen finns inte i den öppna loggen",
      unsigned_too_long: "den här versionen har saknat signatur för länge",
      transition_too_long: "den publicerade listan hör inte till den här versionen",
      manifest_missing: "den signerade listan hittades inte",
      manifest_unreadable: "den signerade listan gick inte att läsa",
    },
    more: "Så kontrolleras chattens kod",
  },
};

export const codeCheckText: Record<Lang, CodeCheckText> = { en, sv };
