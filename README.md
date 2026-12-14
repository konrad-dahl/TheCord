# TheCord - Social Webbapplikation

**Produktionsmiljö:** [thecord.konradsystems.se](https://thecord.konradsystems.se)

**Källkod:** [github.com/konrad-dahl/TheCord](https://github.com/konrad-dahl/TheCord)

## Om Projektet

TheCord är en social plattform för slutna användargrupper. Den började som projektuppgift i kursen Molntjänster och säkerhet (Practical DevOps Production) och visar säker drift med automatiserade flöden och rollbaserad åtkomstkontroll. Kursen är avslutad; projektet driftas nu i egen regi (se Drift & Miljö).

Användare skapar servrar (uppgiftens "circles"), bjuder in medlemmar via delningslänkar och chattar med rollbaserade begränsningar. Rollhierarkin har tre steg: Owner har full kontroll, Moderator kan moderera innehåll och Guest har begränsad åtkomst. Appen har inga direktmeddelanden och inga vänner: allt sker i servrar. (Tabellerna `Conversation` och `DirectMessage` finns kvar i schemat från den ursprungliga uppgiften och inget i gränssnittet använder dem.)

Den som är inloggad är redan inne: hens startsida är appen. `/` och `/en` leder en inloggad person vidare till serverlistan (`/servers`, `/en/servers`), och sidhuvudets logotyp pekar dit. Presentationen (vad TheCord är, vem som får göra vad) är för besökare som inte är inloggade och finns för de inloggade kvar under Om TheCord (`/om`, `/en/about`) i sidfoten. Sidfoten har också länkar till integritetspolicyn och användarvillkoren (se Integritetspolicy och villkor).

### Terminologi: "Circles" och "Servers"

Den ursprungliga uppgiften kallade användargrupperna "circles". I koden och i gränssnittet heter de genomgående "Server", som i Discord och Slack. En Server är funktionellt samma sak som en Circle: en avgränsad användargrupp med rollbaserad åtkomstkontroll.

## Teknisk Stack

Frontend körs på Next.js 16 med App Router och React 19. Komponenter renderas på servern vid första laddningen, därefter hanterar React interaktiviteten i webbläsaren. Routing sker via filsystemet i `src/app/`. Applikationen är en monolit: frontend och backend byggs och körs som en enhet.

Backend består av Next.js API routes (`src/app/api/`). Databasåtkomst går via Prisma ORM mot PostgreSQL. `DATABASE_URL` och `DIRECT_URL` pekar mot samma instans.

Inloggningen sköts av Clerk (Google-inloggning) genom den delade modulen `@konrad-dahl/clerk-kit`. `src/proxy.ts` kör Clerks proxy och `src/lib/auth.ts` kopplar Clerk-personen till en rad i tabellen `User`: första inloggningen skapar raden, eller länkar en befintlig rad med samma e-postadress. En rad som redan hör till en annan Clerk-person länkas om till den nya bara när Clerk svarar att den gamla personen inte finns längre; annars nekas inloggningen, och startsidan säger det och erbjuder utloggning (sidorna skickar inte en nekad inloggning tillbaka till Clerk, som annars skickar tillbaka den i en loop). Kolumnen `clerkId` heter `azureId` i databasen; namnet behölls så att en driftsättning inte ändrar någon tabell.

TypeScript används genomgående med strict mode. Prisma genererar typer från databasschemat. Indata valideras med Zod-scheman som både kontrollerar data vid körning och ger TypeScript-typerna, så klient och server delar samma kontrakt.

Styling ligger i en enda global SCSS-fil (`src/styles/theme.scss`) med design tokens, komponentmönster och utility classes. Inga komponentspecifika CSS-filer används. Paletten (kolgrå bakgrund, senapsgul accent) och typsnitten (Schibsted Grotesk, JetBrains Mono, båda i `src/fonts`) följer portföljens.

### Språk

Gränssnittet finns på svenska och engelska, med samma upplägg som portföljen (mallen står i `docs/public-site-language.md` i den delade dokumentationen). Språket ligger i adressen: svenska sidor ligger i roten (`/`, `/om`, `/integritet`, `/villkor`, `/servers`, `/settings`, `/invite/<kod>`) och engelska under `/en` (`/en`, `/en/about`, `/en/privacy`, `/en/terms`, `/en/servers`, `/en/settings`, `/en/invite/<kod>`). Tre sidor har olika adress på de två språken: Om-sidan (`/om` och `/en/about`), integritetspolicyn (`/integritet` och `/en/privacy`) och användarvillkoren (`/villkor` och `/en/terms`). Varje sida har alltså en adress per språk, och ingen av dem skickar vidare till den andra. Servern läser inget språk ur cookies eller rubriker; den som öppnar en adress får adressens språk. De svenska adresserna är de som alltid funnits, så delade inbjudningslänkar och bokmärken fortsätter fungera (ett gammalt engelskt bokmärke på `/servers` öppnar nu den svenska sidan).

Alla sidadresser står på ett ställe, `src/site/routes.ts`, med `routes`, `pathTo` (bygger en adress, även för `/servers/<id>` och `/invite/<kod>`), `langOf` och `otherLang`. Strängarna ligger i den typade ordlistan `src/i18n/dictionary.ts`, där den svenska delen måste ha samma form som den engelska. Klientkomponenter läser språket ur `I18nProvider`, som varje språks rotlayout ger ett fast värde; serverkomponenter får `lang` av sidan. Språkknappen i sidhuvudet (SV eller EN) är en vanlig länk till samma sida på det andra språket. Publika sidor (startsidan, integritetspolicyn och användarvillkoren) har kanonisk adress, `hreflang`-länkar till båda språken (`en-GB`, `sv-SE`, `x-default` är svenska) och poster i `/sitemap.xml`; sidorna bakom inloggningen är `noindex`. Om-sidan upprepar startsidans text, har startsidan som kanonisk adress och står inte i sitemapen. En adress som inte finns visar en tvåspråkig 404-sida (engelska först, svenska under). Felmeddelanden från servern och från Zod-scheman kommer på engelska och visas på svenska när de finns i ordlistan. Clerks inloggningsruta och kontomeny får sitt språk av `ClerkProvider` (`@clerk/localizations`, `svSE` på de svenska sidorna, genom kitets `withSwedishGaps`, som fyller de strängar Clerks svenska paket lämnar på engelska).

## Navigation

#### Backend-struktur

- **`/src/app/api/servers`** - REST-endpoints för serverhantering (POST, GET, PATCH, DELETE)
- **`/src/app/api/servers/[id]/members`** - Medlemshantering (lista, uppdatera roll, kicka)
- **`/src/app/api/servers/[id]/messages`** - Meddelandehantering med cursor-baserad pagination (GET, POST, och PATCH och DELETE på `[messageId]`). Varje skrivning publicerar en händelse när databasen har sparat den
- **`/src/app/api/servers/[id]/stream`** - Server-Sent Events (GET, kräver medlemskap): nya, redigerade och raderade meddelanden och borttagna medlemmar når varje öppen klient. Strömmen stängs för den som tas bort ur servern
- **`/src/lib/realtime`** - `bus.ts` är händelsebussen (`publish` och `subscribe`, i processens minne) och händelsernas typer, `message.ts` gör om en rad till händelsens form och `merge.ts` lägger hämtade sidor och händelser i klientens meddelandelista
- **`/src/app/api/user/export`** - GDPR data export (GET, returnerar all användardata som JSON)
- **`/src/app/api/user/delete`** - GDPR kontoradering (DELETE, anonymiserar meddelanden och raderar kontot, även hos Clerk)
- **`/src/app/api/health`** - Inloggningens status: autentiseringsläge och om Clerk nås med nyckelparet (200 eller 503)
- **`/src/proxy.ts`** - Clerks proxy, ingen databasåtkomst
- **`/src/lib/rbac.ts`** - Rollbaserad åtkomstkontroll (9 funktioner)
- **`/src/lib/auth.ts`** - Kopplar Clerk-personen till databasraden
- **`/src/lib/public-user.ts`** - Hur en person beskrivs för alla utom hen själv: `toPublicUser` ger `{ id, name }` med namnet färdigräknat på servern (`displayName` i `display-name.ts`), och `toPublicMember` och `toPublicMessage` bygger medlemmar och meddelanden av det. Varje route och serversida som beskriver någon annan går genom dem.
- **`/src/lib/validations`** - Zod-scheman för all indata
- **`/prisma/schema.prisma`** - Databasschema (User, Server, Member, Message, Conversation, DirectMessage)

#### Frontend-struktur

- **`/src/app/(site-sv)`** och **`/src/app/(site)/en`** - Sidorna på svenska (roten) och engelska (`/en`): två rotlayouter och en tunn `page.tsx` per sida som skickar språket vidare
- **`/src/site/pages`** - Sidornas innehåll, delat av båda språken: startsidan (`HomePage`, som leder en inloggad person vidare till serverlistan och annars visar `Landing`, landningssidan med inloggning), Om-sidan med samma innehåll för inloggade (`AboutPage`), appens hemvy med serverlistan (`ServersPage`, med `ServersList` som visar servrarna med senaste meddelandet först, eller första-gången-vyn för den som saknar servrar), server-chatt med två kolumner (`ServerChatPage`), automatisk serverinbjudan via delningslänk (`InvitePage`) kontoinställningar med GDPR-funktioner (`SettingsPage`) och de två juridiska sidorna, integritetspolicyn och användarvillkoren (`PrivacyPage` och `TermsPage`, som båda lägger ut sin text med `LegalDocument`)
- **`/src/components/JoinInvite.tsx`**, **`CopyInviteButton.tsx`** - Att gå med genom att klistra in en inbjudningslänk eller kod (koden plockas ut av `src/site/invite.ts`) och att kopiera en servers inbjudningslänk, både i serverlistan och i chattens sidopanel
- **`/src/site`** - `routes.ts` (alla adresser), `storage.ts` (listan över de cookies och lagringsnycklar TheCord själv sätter; en icke-nödvändig post kräver samtycke och en rad i policyn först), `seo.ts` (metadata och alternativa språk), `AppShell.tsx` (sidans ram: `<html lang>`, Clerk, sidhuvud och sidfot), `RichText.tsx` (läser den lilla inline-markeringen i de juridiska texterna och i raden under inloggningsknappen: **fetstil**, `kod` och `[text](länknamn)`, där länknamnet är villkoren, integritetspolicyn, Om-sidan eller en fast utgående adress), `NotFound.tsx`
- **`/src/app/global-not-found.tsx`** och **`/src/app/sitemap.ts`** - Den tvåspråkiga 404-sidan och sitemap med språkalternativ
- **`/src/components/chat`** - Chattkomponenter (MessageList, MessageInput, ChatContainer, MembersList) och `useMessageStream`, kroken som håller meddelandelistan levande genom strömmen
- **`/src/components/settings`** - GdprActions för export och radering
- **`/src/i18n`** - Ordlistan på engelska och svenska (`dictionary.ts`, med `getT` för serverkomponenter), providern för klientkomponenter och språkknappen i sidhuvudet
- **`/src/components/Footer.tsx`** - Sidfoten. Överst en rad med länkar till integritetspolicyn och användarvillkoren, under den raden "Byggd av" med länken till källkoden på GitHub (och Om TheCord för den som är inloggad). Sidfoten visas inte i chattvyn.
- **`/src/components/Header.tsx`** - Sidhuvudet. Logotypen pekar på serverlistan för en inloggad person och på startsidan för en besökare. Kontokontrollen längst till höger (inloggningsknappen, och efter inloggning avataren med Clerks meny) är kitets `AccountControl`; dess färger kommer från `--account-*` i `theme.scss`, och Clerks ruta får samma färger genom `accountAppearance()` i `src/site/AppShell.tsx`. I demoläge rymmer kontrollen användarväxlaren, som också har valet Utloggad.
- **`/src/styles/theme.scss`** - All styling
- **`/src/app/favicon.ico`**, **`/src/app/icon.svg`** och **`/src/app/apple-icon.png`** - Webbläsarikonen i flikar, bokmärken och på hemskärmen: sidhuvudets T med den senapsgula pricken på sidans kolgrå bakgrund. Den är ritad på ett 16 px-rutnät, så T:ets kanter ligger på hela pixlar vid 16, 32 och 48 px (ikonfilen rymmer just de tre storlekarna). Next.js läser filerna i `src/app` och lägger länkarna i sidhuvudet själv.

#### Konfiguration och infrastruktur

- **`Dockerfile.deploy`** - Bygger produktionsavbilden (standalone-bundle från `next.config.ts`)
- **`.github/workflows`** - `ci.yml` (lint och tester) och `deploy.yml` (driftsättning efter grön CI)
- **`next.config.ts`** - Standalone-utdata, säkerhetsheaders och den gemensamma 404-sidan (`globalNotFound`)
- **`prisma/migrations`** - Databasmigrationer
- **`package.json`** - Beroenden (Next.js 16, Prisma, Zod, Vitest, Clerk)

## CI/CD

Funktionalitet utvecklas i vertikala delar (t.ex. Auth, Server CRUD, Messaging). Varje del går via en gren och en Pull Request, så att `main` alltid går att driftsätta.

Två arbetsflöden i `.github/workflows`:

1. **CI** (`ci.yml`) körs vid push och Pull Request mot `main`: beroenden installeras med frozen lockfile, Prisma-klienten genereras, sedan körs lint och tester.
2. **Deploy** (`deploy.yml`) körs när CI är grön på `main`. Arbetsflödet loggar in på servern över SSH med en nyckel som bara får köra ett enda kommando, så att den kan driftsätta det här projektet och inget annat. Servern kör då sitt eget driftskript för projektet.

Driftskriptet gör tre saker i ordning:

1. Applicerar databasmigrationerna (`prisma migrate deploy`).
2. Bygger avbilden från `Dockerfile.deploy`. Bygget kör `pnpm audit --prod --audit-level high`, så ett beroendeträd med känd allvarlig sårbarhet blir ingen avbild.
3. Byter ut containern.

Misslyckas migrationerna eller bygget stannar driftsättningen innan containern byts, och den körande versionen står kvar.

## Arkitektur och Säkerhet

### Autentisering

Clerk sköter inloggningen och sessionen. Modulen `@konrad-dahl/clerk-kit` kontrollerar dessutom att en token är utfärdad för appens eget ursprung (`AUTH_ALLOWED_ORIGINS`), så att en token från ett annat projekt inte duger här. Applikationen lagrar bara kopplingen mellan Clerk-personen och sin egen databasrad.

Rollbaserad åtkomstkontroll (RBAC) implementeras som nio rena funktioner i `src/lib/rbac.ts`. Varje funktion tar användar-ID och resurs-ID och returnerar en boolean efter att ha kontrollerat behörighet mot databasen. Det gör dem testbara utan mock-databas och håller auktoriseringen skild från affärslogiken.

### RBAC

Åtkomst till funktioner styrs av en matris där varje roll har specifika behörigheter:

**Owner** har full kontroll över servern: skapa och radera servern, ändra inställningar, befordra och degradera medlemmar, kicka alla utom sig själv och radera alla meddelanden.

**Moderator** kan moderera innehåll: kicka gäster, radera meddelanden från gäster och andra moderatorer och skapa inbjudningslänkar.

**Guest** har minimal åtkomst: kan skriva i vanliga servrar (inte i restricted servers) och radera egna meddelanden.

Matrisen implementeras av funktioner som `canKickMember`, `canDeleteMessage` och `canEditServer`, som kontrollerar både den agerande användarens roll och målresursens ägare innan en operation tillåts.

### Data Minimization och GDPR

Endast nödvändig persondata lagras (`email`, `clerkId`, `name`, och servrarnas, medlemskapens och meddelandenas egna fält). Appen och databasen sparar inga IP-adresser, platsdata eller enhetsavtryck. Serverns kantnod (Caddy) loggar däremot varje anrop med tid, IP-adress, metod, sökväg utan frågedel, svarskod, storlek och svarstid, utan rubriker och cookies, i högst 14 dagar.

Vid kontoradering raderas först personen hos Clerk; misslyckas det avbryts raderingen, så att inget halvfärdigt konto blir kvar. Sedan anonymiseras användarens meddelanden, så att konversationen finns kvar för andra medlemmar. Raderade användare visas som "Raderad användare" ("Deleted user" på engelska), också hos dem som har servern öppen just då: kontoraderingen skickar `member.removed` för varje medlemskap som försvinner. Meddelanden som blivit kvar efter en radering kan sedan inte raderas ett och ett; de försvinner först när servern raderas. Användarens servrar, medlemskap och personuppgifter raderas helt med cascade delete.

E-postadressen når bara personen själv: inställningssidan, den egna dataexporten (där andra medlemmar bara syns som antal), inloggningen i `src/lib/auth.ts` och demoläget, där användarväxlaren visar sin egen användare. Allt som beskriver någon annan (en medlem, en meddelandeförfattare, en serverägare, den som skrev senaste meddelandet i serverlistan) går genom `toPublicUser` och får bara `{ id, name }`. Namnet räknas fram på servern: namnet, eller delen av adressen före @ när inget namn finns. Databasfrågorna läser kolumnen `email` för just det, och ingen route eller serversida skickar den vidare, så ett svar från `/api/servers` och dess underrouter, och propsen till chattens klientkomponenter, saknar nyckeln `email`. Händelserna i den levande strömmen (`/api/servers/<id>/stream`) bär samma offentliga form, så inte heller de innehåller någon e-postadress.

### Skydd mot attacker

Säkerheten byggs i lager där ingen enskild mekanism är kritisk.

Indata valideras med Zod-scheman både i webbläsaren (direkt återkoppling) och på servern (säkerhet). Schemana definierar längd, tecken och obligatoriska fält, och ett fel ger ett konkret felmeddelande.

SQL-injection förhindras av Prisma: all databasåtkomst går via prepared statements där parametrar hanteras skilt från frågestrukturen.

XSS förhindras av Reacts inbyggda escaping. Postar någon `<script>alert('xss')</script>` i chatten renderas det som text.

Clickjacking förhindras med `X-Frame-Options: DENY`, och `X-Content-Type-Options: nosniff` samt `Referrer-Policy: strict-origin-when-cross-origin` sätts på varje svar från `next.config.ts`. HSTS sätts av serverns edge (Caddy).

Containern körs som användaren `node` med skrivskyddat filsystem, alla Linux-capabilities borttagna och gränser på 1 CPU och 512 MB minne.

### Användarens Data Hantering

Användare exporterar sin persondata från inställningssidan (`/settings`) som en JSON-fil med profil, medlemskap, ägda servrar och meddelanden. Det uppfyller GDPR-kraven på dataportabilitet och rätt till åtkomst. Filen innehåller personens egen e-postadress och ingen annans: medlemmarna i en ägd server syns som ett antal.

Kontoradering sker på samma sida och raderar profilen och alla personuppgifter. Meddelanden anonymiseras genom att länken till användarkontot tas bort, och visas som "Deleted user". Användarens egna servrar raderas helt, med alla medlemmar och meddelanden.

### Integritetspolicy och villkor

Integritetspolicyn (`/integritet`, `/en/privacy`) och användarvillkoren (`/villkor`, `/en/terms`) är publika sidor på båda språken, med gäller-från-datum 2026-12-14. Konrad Dahl är personuppgiftsansvarig som privatperson och kontakten är contact@konradsystems.se. Texterna ligger i ordlistan (`privacy` och `terms` i `src/i18n/dictionary.ts`), skrivna var för sig på svenska och engelska men med samma avsnitt, och visas av `LegalDocument` med samma layout som inställningssidan. Policyn beskriver det som står ovan: vilka uppgifter som sparas, vem som ser vad, hur länge de sparas, export och radering, Clerk som personuppgiftsbiträde med delat ansvar (Clerk håller inloggningen, TheCord appens uppgifter och länken till Clerk-personen), hostingen och serverloggen, och vilka cookies och vilken lagring i webbläsaren som sätts (Clerks inloggningscookies och Clerks lagring, och inställningen `debug-mode` som sparas när omkopplaren "Visa blockerade åtgärder" används). Säkerhetskopiorna (nattlig databaskopia och Hetzners dagliga serveravbild, båda 7 dagar) styrs av serverns drift och står i dess driftsdokumentation. En ändring av vad appen sparar, hur länge, hos vem eller vad andra medlemmar får se ändrar texterna i samma commit.

## Drift & Miljö

#### Produktionsmiljö

Applikationen körs som en container på en Linuxserver som jag själv administrerar, med PostgreSQL 16 på samma server. Varje applikation på servern ligger i ett eget Docker-nätverk. Utgående trafik mot internet är spärrad utom mot Cloudflares adressintervall, där Clerk nås, och serverns övriga tjänster är stängda för containern. Databasen nås över applikationens eget nätverk. Clerk är den enda externa tjänst appen anropar.

Push till `main` kör CI och driftsätter automatiskt när den är grön (se CI/CD).

#### Databasmiljö

Databasen `thecord` ligger i serverns PostgreSQL. `DATABASE_URL` och `DIRECT_URL` får samma värde. Migrationerna appliceras av driftskriptet före varje driftsättning.

#### Övervakning

`GET /api/health` visar om inloggningen fungerar: autentiseringsläget och om Clerks nyckelpar nås från processen.

## Testning

Projektet har 218 enhetstester i Vitest, fördelade på elva områden:

- **RBAC-funktioner** (18 tester): alla behörighetsregler för meddelande-, medlems- och rollhantering enligt BDD-scenarion
- **Zod-validering** (25 tester): korrekt indatavalidering och skydd mot injection
- **Invite-systemet** (13 tester): kodgenerering, join-flöde och säkerhetslogik
- **Sanity-tester** (3 tester): grundläggande smoke tests
- **Språk och adresser** (33 tester): `langOf`, `otherLang` och `pathTo` för varje sida, samma nycklar i båda ordlistorna, metadata och sitemap med språkalternativ (integritetspolicyn och villkoren med), och ett test som ser till att ingen sidadress skrivs för hand utanför `routes.ts`
- **Inbjudningslänkar** (4 tester): koden plockas ur en inklistrad länk på båda språken eller tas som den är, och text som inte är en inbjudan nekas
- **Relativ tid** (4 tester): "nu", minuter, timmar, dagar och datum i serverlistans senaste-meddelande-rad, på båda språken
- **Personuppgifter i svaren** (18 tester): `toPublicUser`, `toPublicMember` och `toPublicMessage` släpper aldrig igenom en e-postadress, och svaren från medlems-, meddelande- och serverroutes (med falska databasrader som bär adresser) och propsen i den serverrenderade chattsidan saknar både nyckeln `email` och varje adress
- **Juridiska sidor** (10 tester): integritetspolicyn och villkoren har samma avsnitt, block och listlängder på båda språken och gäller från 2026-12-14, varje länk i texterna pekar på ett känt namn och ingen markering blir kvar i den renderade sidan, båda sidorna renderas på båda språken, och sidfotens länkrad ligger ovanför raden "Byggd av"
- **Cookies och lagring** (5 tester): varje användning av `document.cookie`, `localStorage`, `sessionStorage`, `indexedDB` och cookie-sättande anrop i `src/` måste stå i listan i `src/site/storage.ts`, ingen post är icke-nödvändig, och integritetspolicyns avsnitt om cookies nämner exakt de poster som sätts i produktion, på båda språken
- **Realtid** (84 tester): bussen (leverans bara till den servern, avanmälan, en delad instans på `globalThis`) och händelsernas form (13), sammanslagningen av händelser och hämtade sidor i meddelandelistan (25), skrivrouternas publicering efter att databasen har sparat (14), strömmens route med behörighet, rubriker, heartbeat och stängning (15) samt kroken som återansluter, väntar tre sekunder med raden "Återansluter…" och efter trettio faller tillbaka på att hämta var femte sekund (17)

Testsviten körs i CI och stoppar driftsättningen vid fel.

## Användarscenarier

En ny besökare landar på startsidan. Är hen inte inloggad finns en knapp som startar inloggningen hos Clerk (Google), och under knappen en rad om att man genom att logga in godkänner villkoren och integritetspolicyn (båda länkade). Efter inloggningen kommer personen till serverlistan, appens hemvy. Den som redan är inloggad hamnar där direkt, också när hen öppnar `/` eller `/en`.

Den som inte är med i någon server ser en första-gången-vy med två vägar in: starta en server, eller gå med via en inbjudan genom att klistra in länken eller koden. Den som har servrar ser dem med den med senaste meddelandet först (avsändare, början av meddelandet och tid), och kan skapa en ny server eller gå med via en inbjudan från sidhuvudet i listan.

Vid skapandet anger personen ett namn och väljer vem som får skriva: alla, eller "Gäster kan bara läsa" (`isRestricted`), så att bara Owner och Moderator skriver. Den nya servern öppnas direkt, och dess sidopanel har knappen för att kopiera den delbara inbjudningslänken (servern får en unik invite-kod). Sidopanelen visar också personens roll i servern och en knapp tillbaka till alla servrar.

Den som får länken loggar in via Clerk (om hen inte redan är inloggad), läggs till som Guest och hamnar direkt i server-chatten. Länken följer språket i gränssnittet där den kopieras (`/invite/<kod>` på svenska, `/en/invite/<kod>` på engelska), och båda öppnar samma server.

Chattvyn har två kolumner: meddelanden till vänster och medlemslista till höger. Ett nytt, redigerat eller raderat meddelande når alla som har servern öppen inom en sekund: sidan frågar inte efter dem, servern skickar dem när de har skett. Förlorar webbläsaren förbindelsen visas efter tre sekunder raden "Återansluter…", och när förbindelsen är tillbaka hämtas de senaste meddelandena på nytt, så inget saknas och inget visas två gånger. Namnen färgkodas efter roll (Owner senap, Moderator grönblå, Guest grå). Över egna meddelanden visas edit- och delete-knappar; Edit öppnar en inline-redigering.

Owner hanterar medlemmar i sidopanelen. Varje medlem har en expanderbar rad med åtgärderna för medlemmen. För Guest finns en rolldropdown där Owner kan befordra till Moderator. Owner kan ta bort medlemmar utom sig själv; Moderator kan ta bort Guests men inte andra Moderatorer eller Owner. Borttagningen bekräftas på knappen.

Meddelandeborttagning följer RBAC-matrisen: alla raderar sina egna, Moderator och Owner raderar Guests och andra Moderators, och bara Owner raderar Owners. Delete-knappen visas bara för den som har behörighet. Under serverns namn finns omkopplaren "Show blocked actions": den visar också knappar som rollen saknar behörighet till, och servern avvisar dem, vilket gör att RBAC-reglerna går att pröva i gränssnittet.

I `/settings` ser användaren sin profil och antalet ägda servrar och medlemskap. GDPR-sektionen har "Export Data" (nedladdningsbar JSON-fil) och "Delete Account" (tvåstegsbekräftelse, raderar kontot permanent).

## Beslut I Arkitekturen

Autentisering är Clerks problem, auktorisering är min kod. Att inte bygga OAuth-flöden, token-refresh och sessionshantering själv låter mig lägga tiden på RBAC-logiken: vem som får göra vad.

Appen är en monolit med frontend och backend i samma bygge. Next.js API-routes ligger i samma bygge som frontend-koden, vilket förenklar driftsättningen och minskar antalet rörliga delar.

Meddelanden når klienterna med Server-Sent Events i samma ögonblick som de sparas. Appen hade först polling var 2:a sekund, eftersom WebSockets föll bort när den låg på Azure Static Web Apps, som kräver SignalR som separat tjänst för dem. Nu när appen kör på egen server räcker en envägsström över vanlig HTTP: webbläsarens `EventSource` återansluter av sig själv och inget nytt beroende behövs. Varje skrivande route (skapa, redigera, radera, kicka) publicerar en händelse på bussen i `src/lib/realtime/bus.ts` när databasen har sparat, och `GET /api/servers/[id]/stream` skickar händelserna vidare till varje öppen klient i den servern (med `Cache-Control: no-cache, no-transform` och `X-Accel-Buffering: no`, och en kommentarsrad var 25:e sekund så att ingen mellanhand stänger en tyst förbindelse).

Strömmen har ingen historik. När klienten startar och varje gång förbindelsen kommer tillbaka hämtar den de senaste meddelandena precis som förut och lägger sedan händelserna ovanpå, per meddelande-id, så ett avbrott lämnar inget hål och ingen dubblett. Händelser som kommer medan sidan hämtas väntar och läggs på efter den. Är strömmen borta i 30 sekunder hämtar klienten sidan var 5:e sekund tills den är tillbaka. Misslyckas en hämtning medan strömmen är uppe försöker klienten igen efter 3 sekunder, med längre väntan för varje misslyckande (högst 30). Det är det enda som liknar polling kvar.

Bussen ligger i processens minne, på `globalThis` som Prisma-klienten, så den når bara klienter som är anslutna till samma instans. Appen körs som en container, så det räcker. Körs den som flera instanser måste bussen bytas mot Postgres LISTEN/NOTIFY; `publish` och `subscribe` i `bus.ts` är det enda som ändras, ingen route och ingen komponent.

Zod är ett val för typsäkerhet lika mycket som för validering: scheman genererar TypeScript-typerna, så frontend och backend delar exakt samma förståelse för giltig data, och kompilatorn säger till när ett schema ändras.

All styling ligger i en enda fil (`src/styles/theme.scss`) utan komponentmoduler. Det var snabbast att bygga och hålla konsekvent. Det offrar komponentinkapsling och ger risk för namnkonflikter i större skala.

RBAC-funktionerna är rena funktioner som tar ID:n och returnerar en boolean. Inga klasser, inget tillstånd. Permissions-matrisen lever i koden, inte i en databastabell, så logiken syns och versionshanteras. Behöver behörigheterna bli dynamiska måste designen ändras.

Säkerheten är byggd i lager: Zod validerar indata, Prisma förhindrar SQL-injection, React förhindrar XSS, headers förhindrar clickjacking, RBAC kontrollerar behörighet och containern körs med minsta möjliga rättigheter. Inget lager är perfekt, men tillsammans täcker de det mesta.

## Historik

Appen kördes först på Azure Static Web Apps, där kursen krävde Azure, och därefter på Vercel med databas hos Supabase. I augusti 2026 flyttade den till en egen server. Den största tekniska utmaningen på Azure var att Next.js middleware skapade redirect-loopar mot Static Web Apps egen inloggning; lösningen var då att ta bort middleware. Med Clerk finns en proxy igen (`src/proxy.ts`).

Next.js 16 gjorde route-parametrar asynkrona, vilket krävde refaktorering av alla dynamiska routes.

Kända kompromisser: händelsebussen ligger i processens minne och når bara den instans som kör (en container; flera instanser kräver LISTEN/NOTIFY, se Beslut i arkitekturen), en monolit och en enda SCSS-fil.

## Installation och Lokal Utveckling

Projektet kräver Node.js 22 och pnpm. Efter `pnpm install` genererar `postinstall` Prisma-klienten.

**Förhandsvisning på servern.** Verbet `preview` (se `system_bash_utils.md`) kör appen som en process på VPS:en: `preview start thecord <port> --src <klon>`. Verbet startar en tillfällig PostgreSQL 16 som process på en unix socket, kör `pnpm exec prisma migrate deploy`, läser in påhittad data från `prisma/preview-seed.sql` och startar appen. Förhandsvisningen kör alltid demo-inloggningen (`AUTH_MODE=demo`; flaggan `--demo` godtas men ändrar inget): ingen tjänst anropas (typsnitten Schibsted Grotesk och JetBrains Mono ligger i repot under `src/fonts`), och en användarväxlare i sidhuvudet väljer bland sju påhittade användare, eller Utloggad, genom cookien `demo_user` (Frida är med i ingen server och visar första-gången-vyn; de övriga har servrar; Utloggad visar startsidan). `preview stop thecord` tar bort processen, databasen och tunneln.

**Utan verbet.** `DATABASE_URL` och `DIRECT_URL` pekar mot en PostgreSQL-instans (samma URL för båda). Därefter körs `pnpm exec prisma migrate deploy` och `pnpm dev` på localhost:3000. Inloggningen sker genom den delade Clerk-modulen `@konrad-dahl/clerk-kit` (se `src/lib/auth.ts`): `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` och `AUTH_ALLOWED_ORIGINS` (kommaseparerade ursprung, krävs i produktion) sätts i miljön. Med `AUTH_MODE=demo` (och `NEXT_PUBLIC_AUTH_MODE=demo` för webbläsaren) används demo-användarna via cookien `demo_user`; i produktion krävs då även `AUTH_DEMO_IN_PRODUCTION=yes`. Kolumnen `User.azureId` innehåller Clerk-användarens id; den behöll sitt ursprungliga namn så att en driftsättning inte ändrar någon tabell.

## Dokumentation

Förutom denna README finns git-historiken, som visar hur varje del byggdes.

Inline-dokumentation finns i källkoden där RBAC-funktioner kommenteras med regler och användningsexempel, API-routes dokumenteras med parameter-typer och returvärden, och Zod-scheman inkluderar felmeddelanden för varje validering.
