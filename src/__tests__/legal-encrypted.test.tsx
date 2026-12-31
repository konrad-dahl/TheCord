// The legal texts of the encrypted service (src/i18n/legal-e2ee): the same sections in both languages, every link leads
// somewhere, they say what the card asks (the encryption, what the server still sees, the 90 days, the processors, the second
// step, the notice-and-action path), they are shown only while the switch is on, and they carry none of the claims that stop
// being true once the service is encrypted. A second group ties the claims of the audit's list (1.4) to the code.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dictionary, type Lang, type LegalDoc } from "@/i18n/dictionary";
import { LEGAL_KEYS, encryptedTexts, legalDoc, type LegalKey } from "@/i18n/legal-e2ee";
import NoticePage from "@/site/pages/NoticePage";
import PrivacyPage from "@/site/pages/PrivacyPage";
import ReportPage from "@/site/pages/ReportPage";
import TermsPage from "@/site/pages/TermsPage";
import GuidelinesPage from "@/site/pages/GuidelinesPage";
import { CONTACT_EMAIL, LINK_NAMES, parseInline } from "@/site/RichText";
import { E2EE_TERMS_VERSION, TERMS_VERSION, currentTermsVersion, hasAcceptedTerms } from "@/lib/terms";
import { REPORT_EVIDENCE_DAYS } from "@/lib/e2ee-server/report-evidence";
import { CIPHERTEXT_FLOOR_DAYS } from "@/lib/e2ee-server/limits";
import { storageAllowlist } from "@/site/storage";

const langs: Lang[] = ["en", "sv"];
const sentences = (doc: LegalDoc) => doc.sections.flatMap((s) => s.blocks.flat());
const text = (doc: LegalDoc) => sentences(doc).join("\n");
const everything = (lang: Lang) => LEGAL_KEYS.map((key) => text(encryptedTexts[lang][key])).join("\n");

afterEach(() => vi.unstubAllEnvs());

describe("the encrypted texts", () => {
  it("hold the same sections, blocks and list lengths in both languages", () => {
    for (const key of LEGAL_KEYS) {
      const shape = (doc: LegalDoc) => doc.sections.map((s) => s.blocks.map((b) => (Array.isArray(b) ? b.length : 0)));
      expect(shape(encryptedTexts.sv[key]), key).toEqual(shape(encryptedTexts.en[key]));
    }
  });

  it("name every link they use and leave no markup behind", () => {
    for (const lang of langs) {
      for (const key of LEGAL_KEYS) {
        for (const sentence of sentences(encryptedTexts[lang][key])) {
          for (const part of parseInline(sentence)) {
            if (part.kind === "link") expect(LINK_NAMES).toContain(part.name);
            expect(part.text).not.toMatch(/\*\*|`|\]\(|\[/);
          }
        }
      }
    }
  });

  it("apply from the date of the encrypted service's terms, which is the version a person is asked to accept", () => {
    for (const lang of langs) {
      for (const key of LEGAL_KEYS) expect(encryptedTexts[lang][key].applies).toContain(key === "privacy" ? "2026-12-31" : E2EE_TERMS_VERSION);
    }
  });

  it("describe the encryption and what it does not protect, in both languages", () => {
    const en = text(encryptedTexts.en.privacy);
    for (const phrase of ["end-to-end encrypted", "MLS (RFC 9420", "We hold no master key", "your history is gone", "even if you still have your recovery key", "the limit of a web client", "chat.thecord.konradsystems.se", "100 members", "10 people in a voice room"]) {
      expect(en.toLowerCase(), phrase).toContain(phrase.toLowerCase());
    }
    const sv = text(encryptedTexts.sv.privacy);
    for (const phrase of ["end-to-end-krypterat", "MLS (RFC 9420", "Vi har ingen huvudnyckel", "din historik borta", "även om du har kvar återställningsnyckeln", "gränsen för en webbklient", "chat.thecord.konradsystems.se", "100 medlemmar", "10 personer i ett röstrum"]) {
      expect(sv.toLowerCase(), phrase).toContain(phrase.toLowerCase());
    }
  });

  it("list what the server still sees: membership, presence, typing, read markers and timing", () => {
    const section = (lang: Lang, title: string) => encryptedTexts[lang].privacy.sections.find((s) => s.title === title)!.blocks.flat().join("\n").toLowerCase();
    const en = section("en", "What the server still sees");
    for (const word of ["membership", "presence and typing", "read markers", "timing and size", "ip addresses"]) expect(en, word).toContain(word);
    const sv = section("sv", "Vad servern fortfarande ser");
    for (const word of ["medlemskap", "närvaro och skrivning", "läsmarkörer", "tid och storlek", "ip-adresser"]) expect(sv, word).toContain(word);
  });

  it("name the 90 days of evidence and the commitment in the privacy policy, and offer no signed copy on the report page", () => {
    expect(REPORT_EVIDENCE_DAYS).toBe(90);
    for (const lang of langs) expect(text(encryptedTexts[lang].privacy), lang).toContain("90");
    expect(text(encryptedTexts.en.privacy)).toMatch(/commitment/i);
    expect(text(encryptedTexts.sv.privacy)).toMatch(/åtagande/i);
    // No screen sends a message with a report, so the report page speaks of none
    expect(text(encryptedTexts.en.report)).not.toMatch(/made with the flag|flagged message|copy of its text/i);
    expect(text(encryptedTexts.sv.report)).not.toMatch(/flaggan|flaggat meddelande|kopia av texten/i);
    for (const lang of langs) expect(text(encryptedTexts[lang].report), lang).not.toMatch(/signed it|signerade|commitment|åtagande|90/i);
  });

  it("say how long ciphertext is kept, what deletes it sooner and what deleting a public channel does not", () => {
    const keep = (lang: Lang, title: string) => encryptedTexts[lang].privacy.sections.find((s) => s.title === title)!.blocks.flat().join("\n");
    const en = keep("en", "How long we keep the data");
    for (const phrase of [
      `once every device in the conversation has fetched it and it is at least ${CIPHERTEXT_FLOOR_DAYS} days old`,
      "when a conversation is deleted",
      "a private channel is deleted",
      "deleting a public channel does not delete the ciphertext",
    ]) expect(en).toContain(phrase);
    const sv = keep("sv", "Hur länge vi sparar uppgifterna");
    for (const phrase of [
      `när varje enhet i konversationen har hämtat det och det är minst ${CIPHERTEXT_FLOOR_DAYS} dagar gammalt`,
      "när en konversation raderas",
      "en privat kanal raderas",
      "raderar inte chiffertexten",
    ]) expect(sv).toContain(phrase);
    expect(text(encryptedTexts.en.privacy)).not.toMatch(/ciphertext[^.]*stays until the conversation/);
    expect(text(encryptedTexts.sv.privacy)).not.toMatch(/chiffertext[^.]*ligger kvar tills konversationen/);
    expect(text(encryptedTexts.en.privacy)).toContain("how far it has fetched");
    expect(text(encryptedTexts.sv.privacy)).toContain("hur långt den har hämtat");
  });

  it("name the processors: Clerk, Brevo, Hetzner and LiveKit, and Cloudflare, which holds the name records", () => {
    for (const lang of langs) {
      const privacy = text(encryptedTexts[lang].privacy);
      for (const name of ["Clerk", "Brevo", "Hetzner", "LiveKit", "Cloudflare"]) expect(privacy, `${lang} ${name}`).toContain(name);
    }
  });

  it("name TheCord's own second step and the recovery key", () => {
    const en = text(encryptedTexts.en.privacy);
    expect(en).toContain("**Second step:**");
    expect(en).toContain("**Recovery:**");
    expect(text(encryptedTexts.sv.privacy)).toContain("**Andra steget:**");
    expect(text(encryptedTexts.sv.privacy)).toContain("**Återställning:**");
    expect(text(encryptedTexts.en.terms)).toMatch(/second step/);
    expect(text(encryptedTexts.sv.terms)).toMatch(/andra steg/);
  });

  it("give the legal contact in one place and point to the notice-and-action page from the others", () => {
    for (const lang of langs) {
      expect(text(encryptedTexts[lang].privacy)).toContain(CONTACT_EMAIL);
      expect(text(encryptedTexts[lang].notice)).toContain(CONTACT_EMAIL);
      for (const key of ["privacy", "report", "guidelines"] as const) expect(text(encryptedTexts[lang][key]), `${lang} ${key}`).toContain("](notice)");
    }
  });

  it("say that a lost key is a lost history, in the terms as well", () => {
    expect(text(encryptedTexts.en.terms)).toMatch(/history is lost and we cannot restore it, even with the recovery key/);
    expect(text(encryptedTexts.sv.terms)).toMatch(/går din historik förlorad och vi kan inte återställa den, även om du har återställningsnyckeln/);
  });

  it("carry none of the claims that stop being true once the service is encrypted", () => {
    const gone = [
      /(messages|files|text) (are|is) not end-to-end encrypted/i,
      /(meddelanden|filer|text) (är|var) inte end-to-end-krypterade/i,
      /stored like other messages/i,
      /sparas som andra meddelanden/i,
      /We remove it at once/i,
      /Vi tar bort det direkt/i,
      /text of the message as it was when you reported/i,
      /meddelandets text så som den var när du rapporterade/i,
      /no earlier version is kept/i,
      /ingen tidigare version sparas/i,
      /other people's included/i,
      /även andras/i,
      /Whoever joins through the invite link also sees the messages already/i,
      /We look at a direct message in the conversation/i,
    ];
    for (const lang of langs) for (const pattern of gone) expect(everything(lang), `${lang} ${pattern}`).not.toMatch(pattern);
  });

  it("say that calls are end-to-end encrypted, wherever they say it of messages, and nowhere that they are not", () => {
    for (const lang of langs) {
      expect(everything(lang), lang).not.toMatch(/calls are not end-to-end|voice is the exception|encryption of voice is planned|samtal är inte end-to-end|röst är undantaget|kryptering av röst är planerad/i);
      for (const key of ["terms", "notice"] as const) {
        expect(text(encryptedTexts[lang][key]), `${lang} ${key}`).toContain(lang === "en" ? "Messages, files and calls are end-to-end encrypted, and we can neither read nor hear them." : "Meddelanden, filer och samtal är end-to-end-krypterade, och vi kan varken läsa eller höra dem.");
      }
    }
  });

  it("promise no way to report one encrypted message from the app, which has none", () => {
    for (const lang of langs) {
      for (const key of ["report", "notice"] as const) expect(text(encryptedTexts[lang][key]), `${lang} ${key}`).not.toMatch(/you can report a message|du kan rapportera ett meddelande/i);
      expect(dictionary[lang].landing.abilities.map((row) => row.action).join("\n")).not.toMatch(/report a message|rapportera ett meddelande/i);
    }
    expect(text(encryptedTexts.en.report)).toContain("A single encrypted message cannot be reported from the app");
    expect(text(encryptedTexts.sv.report)).toContain("Ett enskilt krypterat meddelande går inte att rapportera i appen");
  });

  it("say what the server still sees of a call, and that every member of the server could open one", () => {
    const part = (lang: Lang, title: string) => encryptedTexts[lang].privacy.sections.find((s) => s.title === title)!.blocks.flat().join("\n");
    const en = part("en", "Voice and LiveKit");
    for (const phrase of ["IP address of everyone in a room", "which room they are in and when", "whether their microphone is on", "size and timing of the packets", "cannot hear the call", "every member of that server could open the sound"]) expect(en).toContain(phrase);
    const sv = part("sv", "Röst och LiveKit");
    for (const phrase of ["IP-adressen för alla i ett rum", "vilket rum de är i och när", "om deras mikrofon är på", "hur stora ljudpaketen är och när de skickas", "kan inte höra samtalet", "varje medlems enhet i den servern"]) expect(sv).toContain(phrase);
    expect(part("en", "What the server still sees")).toContain("**Calls:** who is in which voice room and when, who has muted themselves or turned the sound off, and the size and timing");
    expect(part("sv", "Vad servern fortfarande ser")).toContain("**Samtal:** vem som är i vilket röstrum och när, vem som har stängt av mikrofonen eller ljudet, och hur stora");
  });

  it("say that the old readable messages are deleted, and that backups and the disk can still hold them for a while", () => {
    // The last ones went on 25 December 2026; a server image that holds a database copy from before that is kept until 8 January 2027
    expect(everything("en")).toMatch(/deleted from the service by 25 December 2026/);
    expect(everything("en")).toMatch(/Backups made before that still hold them until the last one runs out on 8 January 2027/);
    expect(everything("sv")).toMatch(/raderades från tjänsten senast den 25 december 2026/);
    expect(everything("sv")).toMatch(/tills den sista går ut den 8 januari 2027/);
    const old = [/purged/i, /that we can still read/i, /rensningen/i, /som vi fortfarande kan läsa/i];
    for (const lang of langs) for (const pattern of old) expect(text(encryptedTexts[lang].privacy), `${lang} ${pattern}`).not.toMatch(pattern);
  });

  it("keep no copy of an encrypted message's text on the server, and say so", () => {
    expect(text(encryptedTexts.en.privacy)).toContain("We keep no other copy of the text of an encrypted message.");
    expect(text(encryptedTexts.sv.privacy)).toContain("Någon annan kopia av texten i ett krypterat meddelande sparar vi inte.");
  });

  it("warn against sending pictures of child abuse wherever they say to send it anyway", () => {
    const claims = { en: { invite: "Send it anyway", warning: "Never send us a picture" }, sv: { invite: "Skicka den ändå", warning: "Skicka aldrig bilder" } };
    for (const lang of langs) {
      for (const [key, places] of [["report", 2], ["notice", 1]] as const) {
        const { invite, warning } = claims[lang];
        expect(text(encryptedTexts[lang][key]).split(invite), `${lang} ${key}`).toHaveLength(places + 1);
        expect(text(encryptedTexts[lang][key]).split(warning), `${lang} ${key}`).toHaveLength(places + 1);
      }
    }
  });

  it("say that the uploader of an encrypted file is stored, as the schema does", () => {
    expect(readFileSync(join(__dirname, "../..", "prisma/schema.prisma"), "utf8")).toMatch(/model Attachment \{[^}]*uploaderId String/);
    expect(text(encryptedTexts.en.privacy)).toContain("For a file it keeps the account that uploaded it.");
    expect(text(encryptedTexts.sv.privacy)).toContain("För en fil sparar den kontot som laddade upp den.");
    expect(text(encryptedTexts.en.privacy)).not.toContain("It does not hold the text, the sender");
    expect(text(encryptedTexts.sv.privacy)).not.toContain("Servern har inte texten, avsändaren");
  });

  it("are written in Swedish in the Swedish version", () => {
    const english = /\b(the|and|you|your|with|that|which|when|will|are|not)\b/i;
    const allowed = /Data Privacy Framework|Report a vulnerability|Security|Cloudflare|LiveKit|Brevo|Clerk/g;
    for (const key of LEGAL_KEYS) {
      for (const sentence of sentences(encryptedTexts.sv[key])) {
        const plain = parseInline(sentence).map((p) => (p.kind === "code" ? "" : p.text)).join("").replace(allowed, "");
        expect(plain, `${key}: ${plain.slice(0, 80)}`).not.toMatch(english);
      }
    }
  });
});

describe("which text a page shows", () => {
  it("is today's while the switch is off and the encrypted service's once it is on", () => {
    for (const lang of langs) {
      for (const key of LEGAL_KEYS) {
        expect(legalDoc(lang, key, false)).toBe(dictionary[lang][key]);
        expect(legalDoc(lang, key, true)).toBe(encryptedTexts[lang][key]);
        expect(encryptedTexts[lang][key]).not.toBe(dictionary[lang][key]);
      }
    }
  });

  it("is read from the server's environment on every render", () => {
    const pages: [LegalKey, (props: { lang: Lang }) => React.ReactElement][] = [
      ["privacy", PrivacyPage],
      ["terms", TermsPage],
      ["guidelines", GuidelinesPage],
      ["report", ReportPage],
      ["notice", NoticePage],
    ];
    for (const lang of langs) {
      for (const [key, Page] of pages) {
        vi.stubEnv("E2EE_ENABLED", "");
        const off = renderToStaticMarkup(<Page lang={lang} />);
        expect(off).toContain(`<h1 class="page-title">${dictionary[lang][key].title}</h1>`);
        vi.stubEnv("E2EE_ENABLED", "true");
        const on = renderToStaticMarkup(<Page lang={lang} />);
        expect(on).toContain(`<h1 class="page-title">${encryptedTexts[lang][key].title}</h1>`);
        expect((on.match(/<h2 /g) ?? []).length).toBe(encryptedTexts[lang][key].sections.length);
        expect(on).not.toMatch(/\*\*|\]\(/);
      }
    }
  });

  it("says nothing of encryption in the live texts, which describe the service as it runs", () => {
    for (const lang of langs) {
      const live = text(dictionary[lang].privacy);
      expect(live).not.toMatch(/MLS|RFC 9420|commitment|åtagande/);
      expect(live).toMatch(lang === "en" ? /not end-to-end encrypted/ : /inte end-to-end-krypterade/);
    }
  });
});

describe("the version of the terms", () => {
  it("follows the switch: today's while it is off, the encrypted service's once it is on, so everyone is asked again then", () => {
    expect(currentTermsVersion({})).toBe(TERMS_VERSION);
    expect(currentTermsVersion({ E2EE_ENABLED: "false" })).toBe(TERMS_VERSION);
    expect(currentTermsVersion({ E2EE_ENABLED: "true" })).toBe(E2EE_TERMS_VERSION);
    expect(E2EE_TERMS_VERSION > TERMS_VERSION).toBe(true);
    expect(hasAcceptedTerms({ termsVersion: TERMS_VERSION })).toBe(true);
    vi.stubEnv("E2EE_ENABLED", "true");
    expect(hasAcceptedTerms({ termsVersion: TERMS_VERSION })).toBe(false);
    expect(hasAcceptedTerms({ termsVersion: E2EE_TERMS_VERSION })).toBe(true);
  });
});

// The claims of the audit's list (1.4), each against the code or the text that now says it
describe("the claims of the audit", () => {
  const src = (path: string) => readFileSync(join(__dirname, "../..", path), "utf8");

  it("no longer says a server is deleted with other people's members and messages: the route refuses while it has others", () => {
    const route = src("src/app/api/user/delete/route.ts");
    expect(route).toMatch(/409/);
    for (const lang of langs) {
      for (const doc of [dictionary[lang].privacy, encryptedTexts[lang].privacy]) {
        expect(text(doc)).not.toMatch(/with all their members, messages and files|med alla sina medlemmar, meddelanden och filer/);
      }
    }
    expect(text(dictionary.en.privacy)).toContain("While it has other members the deletion stops");
    expect(text(dictionary.sv.privacy)).toContain("Har servern andra medlemmar stoppas raderingen");
  });

  it("no longer says an edited message leaves nothing behind: the database and the backups may still hold the old text", () => {
    expect(text(dictionary.en.privacy)).toContain("The database may still hold the overwritten text in its storage until it is cleaned out, and the backups hold it for up to 14 days");
    expect(text(dictionary.sv.privacy)).toContain("Databasen kan ändå ha kvar den överskrivna texten i sin lagring tills den städas bort");
    expect(text(dictionary.en.privacy)).not.toContain("no earlier version is kept");
  });

  it("says who else sees an IP address: the web server's log and the voice server once there is voice", () => {
    for (const lang of langs) {
      expect(text(dictionary[lang].privacy)).toContain("Cloudflare");
      expect(text(dictionary[lang].privacy)).not.toMatch(/relays each request|skickar varje anrop vidare/);
      const encrypted = text(encryptedTexts[lang].privacy);
      expect(encrypted).toContain("LiveKit");
      expect(encrypted).toContain("Cloudflare");
      expect(text(encryptedTexts[lang].privacy)).not.toMatch(/relays each request|skickar varje anrop vidare/);
    }
    // The newsletter form's fingerprint is a keyed hash of the address (src/lib/beta.ts callerKey), so the text says "readable"
    expect(text(dictionary.en.privacy)).toContain("hold no location data and no readable IP addresses");
    expect(text(dictionary.en.privacy)).not.toContain("hold no IP addresses");
  });

  it("says the caller's address is hashed with a secret key and kept as personal data for a day, as callerKey and the sweep do", () => {
    expect(src("src/lib/beta.ts")).toMatch(/createHmac\("sha256", callerSecret\(env\)\)/);
    const claims = {
      en: { has: "a hash of the caller's network address, made with a secret key. We treat that hash as personal data, and it is removed once a day has passed", hasNot: /try them all|every IPv4 address|all IPv4 addresses/ },
      sv: { has: "en hash av anroparens nätverksadress, gjord med en hemlig nyckel. Vi behandlar den hashen som en personuppgift, och den tas bort när ett dygn har gått", hasNot: /prova dem alla|varje IPv4-adress|alla IPv4-adresser/ },
    };
    for (const lang of langs) {
      for (const doc of [dictionary[lang].privacy, encryptedTexts[lang].privacy]) {
        expect(text(doc), lang).toContain(claims[lang].has);
        expect(text(doc), lang).not.toMatch(claims[lang].hasNot);
      }
    }
  });

  it("promises no message in the export, which reads none: the server has nothing readable to put there", () => {
    expect(text(encryptedTexts.en.privacy)).toContain("It cannot hold what the server cannot read.");
    expect(text(encryptedTexts.sv.privacy)).toContain("Den kan inte innehålla det servern inte kan läsa.");
    for (const doc of [dictionary.en.privacy, encryptedTexts.en.privacy]) expect(text(doc)).not.toMatch(/every message you have written/);
    for (const doc of [dictionary.sv.privacy, encryptedTexts.sv.privacy]) expect(text(doc)).not.toMatch(/varje meddelande du har skrivit/);
    expect(src("src/app/api/user/export/route.ts")).not.toMatch(/authorId|prisma\.(message|directMessage|reaction)\b/);
  });

  it("keeps the presence and typing claim true: no code writes them to the database", () => {
    expect(text(dictionary.en.privacy)).toContain("never written to the database");
    expect(src("prisma/schema.prisma")).not.toMatch(/model (Presence|Typing)/);
  });

  it("says the reported person is not told who reported, which the queue enforces for every role", () => {
    for (const lang of langs) {
      expect(text(dictionary[lang].report)).toMatch(lang === "en" ? /do not tell the reported person who reported them/ : /berättar inte för den som rapporteras vem som har rapporterat/);
    }
    expect(src("src/lib/moderation.ts")).toMatch(/report\.targetUserId !== null && report\.targetUserId === reader\.userId\) return false/);
  });

  it("states the cookies the code sets and no others", () => {
    const privacy = text(dictionary.en.privacy);
    expect(privacy).toContain("`thecord_2fa`");
    expect(privacy).toContain("`tc_browser`");
    // The text makes no claim about a cookie banner, which is the safe side whatever the pages load: tc_browser goes to a signed-in
    // browser only and Clerk loads only for a session and on the sign-in and invite pages (src/site/clerk-scope.ts)
    expect(privacy).not.toContain("no cookie banner");
    expect(privacy).toContain("`__client_uat`");
    expect(privacy).toContain("`__clerk_protect_st:clerk.konradsystems.se`");
  });

  it("says tc_browser and Clerk's script come with a session, the sign-in page or the invite page, which the proxy and the page frame do", () => {
    expect(src("src/proxy.ts")).toMatch(/if \(signedIn && browser\.fresh\)/);
    expect(src("src/site/clerk-scope.ts")).toMatch(/SIGN_IN_PAGES: RouteKey\[\] = \["signIn", "invite"\]/);
    const claims = {
      en: {
        has: [
          "TheCord sets no cookie, stores nothing in your browser and loads no script from Clerk",
          "Clerk loads on the sign-in page, on the invite page and while you are signed in, and not on the pages you only read",
          "a random number we set in your browser when you are signed in",
        ],
        hasNot: ["Clerk loads on every page", "the first time your browser opens a page", "signed in or not"],
      },
      sv: {
        has: [
          "sätter TheCord ingen cookie, sparar ingenting i din webbläsare och laddar inget skript från Clerk",
          "Clerk laddas på inloggningssidan, på inbjudningssidan och medan du är inloggad, och inte på sidor du bara läser",
          "ett slumpmässigt tal som vi sätter i din webbläsare när du är inloggad",
        ],
        hasNot: ["Clerk laddas på varje sida", "första gången din webbläsare öppnar", "inloggad eller inte"],
      },
    };
    for (const lang of langs) {
      for (const doc of [dictionary[lang].privacy, encryptedTexts[lang].privacy]) {
        for (const phrase of claims[lang].has) expect(text(doc), phrase).toContain(phrase);
        for (const phrase of claims[lang].hasNot) expect(text(doc), phrase).not.toContain(phrase);
      }
    }
  });

  it("names the two build caches of the encrypted service the way the storage list and the service worker do", () => {
    const entries = ["thecord-build-pin", "thecord-build-files"];
    const worker = src("public/chat-sw.js");
    for (const key of entries) {
      expect(storageAllowlist.find((e) => e.key === key && e.where === "cacheStorage"), key).toBeDefined();
      expect(worker).toContain(`"${key}"`);
      for (const lang of langs) {
        // Both caches are set in production, so the storage test requires the live text to name them and the encrypted text carries the same Cookies section
        expect(storageAllowlist.find((e) => e.key === key)?.inProduction, key).toBe(true);
        expect(text(encryptedTexts[lang].privacy), `${lang} ${key}`).toContain(`\`${key}\``);
        expect(text(dictionary[lang].privacy), `${lang} ${key}`).toContain(`\`${key}\``);
      }
    }
  });
});
