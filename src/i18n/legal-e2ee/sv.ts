import { dictionary, type LegalDoc } from "../dictionary";
import { blockAt, derive, listAt, pick, sectionOf } from "./derive";

/**
 * De svenska texterna för den krypterade tjänsten (D-0417, D-0423). De visas i stället för dem i dictionary.ts från den dag
 * `E2EE_ENABLED=true` (se ./index.ts) och har samma avsnitt, stycken och listlängder som de engelska i ./en.ts.
 */
export const APPLIES = "Gäller från 2026-12-29";
/** The privacy policy has a date of its own: a change to it alone asks nobody to accept again. */
export const PRIVACY_APPLIES = "Gäller från 2026-12-30";

/** Intill varje uppmaning att skicka oss något: att inneha eller titta på en sådan bild är i sig ett brott. */
const CHILD_ABUSE_WARNING = "Skicka aldrig bilder, filmer eller filer som visar sexuella övergrepp mot barn, inte heller som skärmbild för att bevisa något. Skriv var de finns. Du kan också tipsa polisen (114 14) eller ECPAT:s hotline (ecpat.se/hotline).";

const base = dictionary.sv;
const storeList = listAt(sectionOf(base.privacy, "Vilka uppgifter vi sparar").blocks, 0);
const keepList = listAt(sectionOf(base.privacy, "Hur länge vi sparar uppgifterna").blocks, 1);
const whyBase = sectionOf(base.privacy, "Varför vi behandlar uppgifterna").blocks;
const interests = listAt(whyBase, 2);
const rightsBase = sectionOf(base.privacy, "Dina rättigheter").blocks;
const rightsList = listAt(rightsBase, 0);

/** Blocken i Varför vi behandlar uppgifterna: dagens, med intresset för rapporter utvidgat till beviset som följer med en. */
const contract = blockAt(whyBase, 0, "Vi behandlar uppgifterna").replace(
  "och din förfrågan om att gå med i en server.",
  "och din förfrågan om att gå med i en server, dina enheter och nycklar, din återställningsblobb, närvaro och skrivindikator, inbjudningslänkar och den historik dina egna enheter skickar varandra.",
);
const whyBlocks = whyBase.map((block, index) =>
  index === 0
    ? contract
    : index === 2
    ? [
        ...interests.slice(0, 4),
        "**Att ta hand om rapporter:** en rapport läses för att avgöra om ett meddelande eller en person bryter mot riktlinjerna eller lagen. Beviset som följer med en rapport (det signerade meddelandet och nyckelloggen, som sparas i 90 dagar) och dess åtagande bygger på samma intresse: att kunna agera på en rapport och efteråt visa vad som rapporterades och vad som gjordes. Vårt intresse, och de människors som använder servern, är en plats som är trygg att vara på. Där lagen förpliktar oss att agera på en anmälan om olagligt innehåll (lagen om ansvar för elektroniska anslagstavlor), eller en myndighet har rättslig grund att besluta att vi ska lämna ut något, är grunden rättslig förpliktelse enligt artikel 6.1 c, och det vi kan lämna ut är det den här policyn säger att vi har.",
      ]
    : block,
);
const guidelineList = listAt(sectionOf(base.guidelines, "Vad som inte är tillåtet").blocks, 1);
const ownerList = listAt(sectionOf(base.guidelines, "Vad ägare och moderatorer gör").blocks, 1);

export const privacy: LegalDoc = derive(base.privacy, {
  applies: PRIVACY_APPLIES,
  description: "Vad TheCord sparar om dig, vad servern fortfarande kan se i den krypterade tjänsten, varför, hur länge och hur du exporterar eller raderar det.",
  replace: {
    "I korthet": {
      title: "I korthet",
      blocks: [
        [
          "TheCord är end-to-end-krypterat. Meddelanden och filer krypteras på din enhet, och bara personerna i en konversation kan läsa dem. Det kan inte Konrad Dahl, och inte heller den som kommer över servern eller dess säkerhetskopior. Sidan som håller nycklarna levereras av vår server varje gång; se Gränsen för en webbklient under Vad krypteringen skyddar, och vad den inte gör.",
          "Nycklarna finns på dina enheter. Förlorar du alla enheter är din historik borta och vi kan inte få tillbaka den, även om du har kvar återställningsnyckeln.",
          "Servern ser fortfarande vem som är med i vilken konversation, när något skickas och ungefär hur stort det är, ditt namn och din bild, och namnen på servrar och kanaler. Den ser inte vad du skriver.",
          "Inloggningen går via Clerk (USA), och domänens namnposter finns hos Cloudflare (USA). Säkerhetsmejl skickas av Brevo (Frankrike). Servern står i Tyskland.",
          "Du kan ladda ner dina uppgifter och radera ditt konto under Inställningar. Du kan klaga hos Integritetsskyddsmyndigheten (IMY) på [imy.se](imy).",
        ],
        "**Din rätt att invända.** När vi behandlar dina uppgifter för att det ligger i vårt berättigade intresse kan du när som helst invända. Vi slutar då, om vi inte kan visa tvingande skäl som väger tyngre än ditt intresse (artikel 21 i dataskyddsförordningen). Skriv till [contact@konradsystems.se](mail). Detaljerna finns under Varför vi behandlar uppgifterna och Dina rättigheter.",
        "Resten av sidan säger samma sak i detalj.",
      ],
    },
    Personuppgiftsansvarig: {
      title: "Personuppgiftsansvarig och kontakt",
      blocks: [
        "TheCord är en liten social plattform för slutna grupper. Konrad Dahl driver den som privatperson och är personuppgiftsansvarig för uppgifterna i tjänsten.",
        "Den enda adressen för allt är [contact@konradsystems.se](mail): frågor om personuppgifter, begäran om att få dina uppgifter rättade, utlämnade eller raderade, anmälningar om olagligt innehåll (se [Anmäl innehåll](notice)) och frågor från myndigheter. Vi svarar på svenska eller engelska.",
      ],
    },
    "Vilka uppgifter vi sparar": {
      title: "Vilka uppgifter vi sparar",
      blocks: [
        [
          pick(storeList, "**Konto:**"),
          pick(storeList, "**Andra steget:**"),
          pick(storeList, "**Godkännande av villkoren:**"),
          "**Servrar och kanaler:** serverns namn, dess inbjudningskod, om gäster får skriva och när den skapades; för varje kanal dess namn, plats i listan, ämne om den har ett, om den är privat och, för en privat kanal, vem som får läsa den. De är inte krypterade: servern behöver dem för att fungera.",
          pick(storeList, "**Medlemskap:**"),
          "**Inbjudningar och förfrågningar om att gå med:** en inbjudningslänk har en hemlig kod, servern den öppnar, vem som gjorde den, när den går ut, hur många gånger den får användas och har använts, och om den har dragits tillbaka. Serverns namn på inbjudans kort förseglas på enheten hos den som gjorde länken, under en nyckel som stannar i den del av adressen som kommer efter # och aldrig når oss. Varje ny medlem i en server godkänns av serverns ägare eller moderatorer, så när du går med via en länk sparas din förfrågan om att gå med, med servern, ditt konto och tidpunkten. En godkänd förfrågan raderas när medlemmen läggs till. En avslagen förfrågan sparas, med vem som avslog den och när, och visas fortfarande för dig som väntande, så att samma förfrågan inte kan göras om.",
          pick(storeList, "**Inloggningssätt:**"),
          "**Meddelanden, svar, redigeringar, reaktioner och filer, som chiffertext:** för varje sådant har servern en krypterad klump bytes, gruppen den hör till, dess nummer i gruppen, tidpunkten då den kom in och dess storlek (avrundad uppåt till ett fast steg, så storleken säger lite). Servern har inte texten, slaget (ett meddelande, en redigering, en radering, en reaktion), en fils namn eller typ, och ingen nyckel. En fil sparas krypterad och utfylld till en av några få standardstorlekar, och med den sparar vi vilket konto som laddade upp den, vilken konversation eller kanal den lades i, när den laddades upp och när meddelandet med den skickades. Vilket konto som skickade ett meddelande känner servern till medan anropet görs, och det sparas inte med meddelandet. Webbserverns logg sparar i högst 24 timmar tid, adress med sista delen borttagen och sida för varje anrop, så under den tiden kan den visa att ett anrop kom från ett nätverk när ett meddelande kom in.",
          "**Enheter och nycklar:** för var och en av dina enheter dess id, dess certifikat (din identitets publika nyckel och en signatur över enhetens publika nyckel; din identitet är din egen uppsättning nycklar, och det är så de du pratar med vet att det är du), de engångsnycklar den har publicerat så att andra kan lägga till den i en konversation, de commits och välkomstmeddelanden som lägger till och tar bort enheter (krypterade till de enheter de gäller) och en signerad logg över ändringarna i din lista över enheter. Det är publika nycklar och signaturer: ingen privat nyckel lämnar din enhet. För varje enhet och varje konversation den är med i sparar vi också hur långt den har hämtat (numret på det senaste meddelandet och på den senaste ändringen av gruppen), så att vi vet vad som kan raderas. En ny enhets begäran om att få gå med sparas i tio minuter.",
          "**Återställning:** återställningsblobben, som är din identitetsnyckel förseglad i din webbläsare under återställningsnyckeln (den nyckeln har vi aldrig, så blobben kan inte öppnas här), ett hashvärde av ett bevis som släpper den, tidpunkten då du bekräftade varningen om förlorade enheter och nycklar, antalet felaktiga försök och tidpunkten då en spärr upphör.",
          pick(storeList, "**Bilder:**"),
          "**Läsmarkörer och närvaro:** i en server, för varje kanal du har läst i, tidpunkten du har läst fram till; vi sparar den för att visa vad som är nytt för dig. I en direktkonversation skickas din läsmarkör som ett krypterat meddelande till dina egna enheter, och servern ser bara att något kom in. Om du är online, inaktiv eller skriver hålls i den körande serverns minne medan du är ansluten och skrivs aldrig till databasen eller säkerhetskopiorna.",
          "**Röst:** vilket röstrum du är i, och om du har stängt av mikrofonen eller ljudet, så länge du är i rummet. Själva ljudet är end-to-end-krypterat och sparas inte.",
          "**Moderering:** när en ägare eller moderator bannlyser eller tystar en medlem, tar bort en medlem, eller ägaren ändrar en medlems roll, lämnar över servern till en annan medlem, gör en ny inbjudningskod eller startar om en trasig krypterad grupp, skriver servern en post i sin modereringslogg: vad som gjordes, vem som gjorde det, vem det gällde, orsaken som angavs och tidpunkten (och, för en tystning, hur länge den varar, och för en ändrad roll, vilken roll). En bannlysning sparar också vilken roll personen hade, så att den kan hävas enligt samma regler, och en tystning sparar när den upphör. Loggen innehåller ingen meddelandetext.",
          "**Blockeringar:** när du blockerar någon sparar vi de två kontona och tidpunkten.",
          "**Rapporter:** appen har ännu ingen knapp som skickar oss en signerad kopia av ett krypterat meddelande. Kommer en sådan till oss kontrollerar vi signaturen och sparar bevisningen i 90 dagar. Så länge rapporten finns sparar vi vem som rapporterade, vem som rapporterades, servern det gäller om det finns någon, för en rapport om ett meddelande gruppen och dess nummer i gruppen, orsaken du valde i listan, din egen rad om du skrev en (högst 300 tecken), tidpunkten, vem som hanterade den och när, och ett åtagande (commitment): ett hashvärde av det signerade meddelandet och nyckelloggens topp, som inte säger något om meddelandet men låter den som ännu har det visa att det är det som rapporterades. En rapport om en person innehåller inget meddelande. Någon annan kopia av texten i ett krypterat meddelande sparar vi inte. En rapport om ett äldre meddelande som vi fortfarande kan läsa innehåller en kopia av texten. I en server raderas kopian när serverns gamla meddelanden rensas; annars finns den kvar så länge rapporten finns.",
          pick(storeList, "**Aviseringsinställningar:**"),
          "Slår du på aviseringar till en stängd webbläsare sparar vi webbläsarens pushadress, dess två nycklar och ditt språk tills du stänger av dem eller raderar kontot. När ett meddelande kommer skickar vi en krypterad signal utan avsändare och utan text via webbläsartillverkarens pushtjänst (till exempel Google, Mozilla, Apple eller Microsoft), som ser att en signal gick till din webbläsare och när, och som kan behandla det utanför EU.",
          pick(storeList, "**Gränser:**"),
        ],
        "Vi sparar inget lösenord. Appen och dess databas innehåller inga positionsuppgifter och inga läsbara IP-adresser. För att ingen ska kunna översvämma nyhetsbrevsanmälan räknar vi varje anropares anmälningar under en hash av anroparens nätverksadress, gjord med en hemlig nyckel. Vi behandlar den hashen som en personuppgift, och den tas bort när ett dygn har gått sedan dess timme tog slut; städningen körs när någon nästa gång anmäler sig, så en lugn dag kan det dröja längre. Säkerhetsloggen sparar en enkelriktad hash av varje webbläsares eget id. Webbserverns logg och röstservern ser adresser, som det beskrivs under Drift och loggar och Röst och LiveKit. Vad servern ändå kan se av hur du använder TheCord står under Vad servern fortfarande ser.",
      ],
    },
    "Varför vi behandlar uppgifterna": {
      title: "Varför vi behandlar uppgifterna",
      blocks: whyBlocks,
    },
    "Vem som ser vad": {
      title: "Vem som ser vad",
      blocks: [
        [
          "**Medlemmar i en konversation** läser dess meddelanden på sina egna enheter, med avsändarens namn och tiden. Den som går med i en server senare läser inget som skickades innan hen gick med: de tidigare meddelandena krypterades för dem som var där. Serverns ägare och moderatorer godkänner vem som går med.",
          "**Roller** avgör vad medlemmar får göra: ägare och moderatorer kan ta bort, bannlysa och tysta medlemmar efter sin roll, och ägaren kan ändra roller och radera servern. De har inget sätt att läsa ett meddelande som inte är deras: ingen roll har en dold nyckel. Hela listan finns under [Om TheCord](about).",
          "**Moderering:** den som bannlyses eller tystas får veta det, med orsaken, och en tystning också med tiden den upphör. Modereringsloggen, med vem som gjorde vad mot vem och varför, kan läsas av serverns ägare och moderatorer i dess inställningar och av ingen annan. Samma sida listar de personer som är bannlysta från servern, med orsak.",
          "**Direktmeddelanden** kan läsas av de två personerna i konversationen, på sina enheter, och av ingen annan: inte av oss, inte av ägarna och moderatorerna i de servrar ni delar. Du kan starta en konversation med en medlem i en server ni delar, och du kan skicka nya meddelanden bara så länge du fortfarande delar minst en server med den andra personen och ingen av er har blockerat den andra.",
          "**Filer** krypteras innan de lämnar din enhet, och nyckeln för att öppna en fil ligger i meddelandet som nämner den. Bara de som kan läsa meddelandet kan öppna filen. En profilbild, en serverikon, en serverbeskrivning och ett kanalämne är inte krypterade: en profilbild kan öppnas av inloggade personer som delar en server eller en konversation med dig, en ikon av serverns medlemmar, en beskrivning och ett ämne av medlemmarna.",
          "**Närvaro och skrivning:** medan du är ansluten ser medlemmarna i dina servrar om du är online, inaktiv eller offline, och när du skriver i en kanal. Inget av det sparas.",
          "**Din e-postadress** visas för ingen annan användare, varken i gränssnittet eller i uppgifterna som servern skickar till medlemmarnas webbläsare. Andra medlemmar ser ditt namn. Har du inget namn ser de delen av adressen före @.",
          "**Blockeringar:** en blockering ser bara du, under Inställningar. Den du blockerade får inget besked och kan inte se den.",
          "**Rapporter:** en rapport om ett meddelande i en server, eller om en medlem i den, läses av den serverns ägare och moderatorer, som ser vem som rapporterade, orsaken, din rad och, om en sådan har kommit in till oss, meddelandet så som författaren signerade det, med nycklarna till eventuella filer som hör till det. En rapport om ett direktmeddelande, eller om en person du bara mött i en konversation, läses bara av den som driver TheCord, eftersom bara de två personerna i en konversation kan läsa den. Den som rapporteras visas inte en rapport om sig som en självklarhet och får inte veta vem som gjorde den. Ingen utom de som läser rapporten får veta ditt namn. En rapport lämnar ut meddelandet du rapporterar, och bara det, till dem som läser den: resten av konversationen förblir oläsbar för oss.",
        ],
        "Vi säljer inte uppgifterna och använder dem inte till reklam.",
        "Vi har ingen nyckel till dina meddelanden. Begär en myndighet med rättslig grund något lämnar vi bara ut det vi har, det som den här policyn listar, och vi kan inte dekryptera det.",
      ],
    },
    "Hur länge vi sparar uppgifterna": {
      title: "Hur länge vi sparar uppgifterna",
      blocks: [
        "Det du lägger in i tjänsten finns kvar tills det raderas, utan någon fast raderingstid. Undantaget är de krypterade meddelandena på vår server, som vi raderar så som det står nedan:",
        [
          pick(keepList, "**Konto:**"),
          pick(keepList, "**Andra steget:**"),
          pick(keepList, "**Godkännande av villkoren:**"),
          pick(keepList, "**Medlemskap:**"),
          pick(keepList, "**Förfrågningar om att gå med:**"),
          pick(keepList, "**Inbjudningslänkar:**"),
          pick(keepList, "**Inloggningssätt:**"),
          "**Läsmarkörer:** tills du tas bort ur servern, kanalen raderas eller du raderar kontot. I en direktkonversation är en läsmarkör ett meddelande i gruppen av dina egna enheter, och dess chiffertext raderas som för vilket meddelande som helst, och senast när kontot raderas.",
          pick(keepList, "**Närvaro och skrivning:**"),
          "**Meddelanden, svar, redigeringar och reaktioner:** vi raderar chiffertexten för varje sådant från vår server när varje enhet i konversationen har hämtat det och det är minst 30 dagar gammalt; ett jobb gör det en gång om dagen. Detsamma gäller ändringarna som lägger till och tar bort enheter. En enhet som inte har öppnats håller kvar det som skickats sedan den gick med, tills den öppnas eller tas bort. Allt försvinner direkt, hur gammalt det än är, när en konversation raderas (en direktkonversation: när båda kontona är borta), en privat kanal raderas eller en server raderas. En servers publika kanaler delar en grupp, och vi kan inte skilja dem åt i den, så att radera en publik kanal raderar inte chiffertexten för dess meddelanden: den försvinner enligt 30-dagarsregeln. En redigering och en radering är i sig krypterade meddelanden, som servern inte kan skilja från andra, så att radera ett meddelande tar inte bort dess chiffertext direkt; enheterna hos personerna i konversationen slutar visa det. **Filer** sparas skilt från meddelandena: en fils chiffertext tas bort när dess meddelande raderas, när dess konversation, kanal eller server raderas och när kontot som sparade den raderas. På en enhet ligger ett meddelande kvar tills det raderas, enheten tas bort eller webbläsarens data rensas. En kopia som någon redan har gjort genom en skärmbild är deras. En kopia som skickats till oss i en rapport sparas så som det beskrivs under Rapporter.",
          "**Direktmeddelanden:** på samma sätt, med konversationen. Raderar du ditt konto ligger de krypterade meddelandena du skickade kvar i den andra personens konversation, läsbara bara på deras enheter, och visas som Raderad användare. En konversation raderas, med all chiffertext vi har av den, när båda personernas konton är borta.",
          "**Enheter och nycklar:** en enhets certifikat och nyckelpaket tills du tar bort enheten eller raderar kontot (ett engångsnyckelpaket lämnas ut en gång och går ut senast 90 dagar efter att det publicerades); din signerade nyckellogg tills du raderar kontot.",
          "**Återställning:** tills du byter återställningsnyckel eller raderar kontot.",
          pick(keepList, "**Bilder:**"),
          pick(keepList, "**Bannlysningar och tystningar:**"),
          pick(keepList, "**Moderationslogg:**"),
          "**Blockeringar:** tills du tar tillbaka blockeringen eller någon av er raderar kontot.",
          "**Rapporter:** beviset som följde med en rapport (det signerade meddelandet och nyckelloggen) raderas 90 dagar efter att rapporten gjordes, oavsett om den har hanterats. Själva rapporten, med orsaken, din rad, vem som rapporterades, vem som hanterade den, gruppen och numret på det rapporterade meddelandet och åtagandet, ligger kvar så länge servern finns, och en rapport utanför en server tills den som driver TheCord har hanterat den och tar bort den. Raderar du ditt konto ligger rapporterna du gjorde kvar utan koppling till dig och visas som Raderad användare, och rapporterna om dig ligger kvar utan koppling till dig. En rapport är en del av hur en server och sajten tar hand om sina medlemmar. Ber du oss radera en rapport om dig prövar vi det för sig och ger dig vår anledning om vi behåller den, till exempel att den behövs för att hantera ett pågående ärende eller för att försvara ett rättsligt anspråk.",
          pick(keepList, "**Servrar:**"),
          pick(keepList, "**Aviseringsinställningar:**"),
          pick(keepList, "**Gränsräknare:**"),
          pick(keepList, "**Anmälan till nyhetsbrevet:**"),
          pick(keepList, "**Säkerhetslogg:**"),
          pick(keepList, "**Serverlogg:**"),
          pick(keepList, "**Databasloggen:**"),
          pick(keepList, "**Säkerhetskopior:**"),
        ],
        "Om en myndighet med rättslig grund förelägger oss att bevara något sparar vi det så länge föreläggandet gäller, även längre än tiderna ovan.",
      ],
    },
    "Exportera och radera": {
      title: "Exportera och radera",
      blocks: [
        "Under Inställningar laddar du ned en JSON-fil: din profil (med vilken version av villkoren du godkände och när), dina medlemskap, dina aviseringsinställningar, servrarna du äger, de äldre meddelanden du har skrivit som vi fortfarande kan läsa, dina reaktioner, omnämnanden av dig, läsmarkörer, uppgifter om filerna du har laddat upp, rapporterna du gjort (orsaken, din rad, servern, tiden och om den är hanterad; personen eller meddelandet du rapporterade nämns inte), de personer du har blockerat, din säkerhetslogg för de senaste 12 månaderna och moderering som rör dig, och, för varje krypterad direktkonversation, en förteckning över de chiffertexter av den som vi fortfarande har: numret, tiden den sparades, storleken och ett hashvärde, för upp till 5 000 per konversation, de äldsta först. Den kan inte innehålla det servern inte kan läsa. Dina krypterade meddelanden finns på dina enheter, där du kan läsa och kopiera dem; det finns ännu ingen knapp som sparar dem till en fil. En rapport om dig finns inte med i filen som en självklarhet, och inte heller beviset som följer med den, eftersom de innehåller andra människors uppgifter och en rapport kan vara en del av ett pågående ärende. Du kan begära dem enligt artikel 15 genom att skriva till [contact@konradsystems.se](mail). Vi skickar då det de innehåller om dig, med namnet på den som rapporterade och sådant annat som skulle visa vem det var struket, och där vi utelämnar något säger vi vad och varför. Du kan ladda ner filen fem gånger i timmen.",
        "Där kan du också radera dina uppgifter på TheCord och behålla inloggningen, eller radera även den gemensamma inloggningen. Det går till i den här ordningen:",
        [
          "Raderar du även den gemensamma inloggningen sker allt nedan först och vi raderar dig hos Clerk sist. Misslyckas det hos Clerk är dina uppgifter här redan raderade och bara inloggningen finns kvar: logga in igen och radera den en gång till, eller skriv till [contact@konradsystems.se](mail).",
          "Vi raderar ditt konto, dina medlemskap, dina aviseringsinställningar, dina gränsräknare, dina läsmarkörer, bannlysningarna och tystningarna du står under, dina enheter, nycklar och din återställningsblob, gruppen som bara dina egna enheter var med i med det vi har av den, och varje fil du laddat upp, från databasen och från serverns disk.",
          "En server du äger raderas med sin ikon när du är den enda medlemmen i den. Har servern andra medlemmar stoppas raderingen, med en lista över de servrarna och en länk till var och ens inställningar: lämna över servern till en annan medlem, eller radera den där, och radera sedan kontot. Din profilbild raderas med kontot.",
          "De krypterade meddelandena du skickade ligger kvar i de konversationer och servrar där de skickades, läsbara bara för personerna där på deras enheter och utan koppling till dig, och visas som Raderad användare. Vår chiffertext av dem raderas så som det står under Hur länge vi sparar uppgifterna. Vi kan inte radera ett enskilt meddelande av dig, eftersom vi inte kan läsa vilket det är, och därefter kan ingen radera dem ett och ett. Vi säger här vad artikel 11 i dataskyddsförordningen tillåter oss att säga: vi kan inte peka ut ett enskilt meddelande som ditt. Vill du att något ska bort, radera det först; chiffertexten för ett raderat meddelande försvinner som för vilket annat som helst.",
          "Posterna i en servers modereringslogg som nämner dig ligger kvar utan koppling till dig, som Raderad användare. De innehåller åtgärden och orsaken och ingen meddelandetext.",
          "Dina blockeringar försvinner med kontot. Rapporterna du gjorde ligger kvar i kön där de gjordes, utan koppling till dig, och deras bevis försvinner 90 dagar efter att varje rapport gjordes.",
          "En konversation där båda personerna är borta raderas med sina meddelanden.",
        ],
        "Samma Clerk-konto används av Volonto, Dial-In och Drone Delights, så raderar du den gemensamma inloggningen loggas du ut från alla. Raderar du bara dina uppgifter på TheCord finns inloggningen kvar och vi avslutar sessionen du är i. Inget av valen tar bort det som de tjänsterna har sparat.",
        "Raderar du kontot i kontomenyn försvinner bara inloggningen. Det som sajterna har sparat finns kvar, så radera det på varje sajt först, eller skriv till [contact@konradsystems.se](mail).",
      ],
    },
    "Dina rättigheter": {
      title: "Dina rättigheter",
      blocks: [
        [
          "**Tillgång (artikel 15) och dataportabilitet (artikel 20):** exportera dina uppgifter under Inställningar, eller skriv till oss. Det vi har är det som den här policyn listar. Exporten innehåller inte innehållet i dina krypterade meddelanden: vi har det bara krypterat och kan inte läsa det; du läser och kopierar det på dina enheter. Exporten innehåller inte allt vi har om dig; skriv till oss om resten.",
          pick(rightsList, "**Rättelse"),
          "**Radering (artikel 17):** radera kontot under Inställningar, eller enskilda meddelanden i appen. Vi kan inte hitta ett enskilt meddelande på begäran, eftersom vi inte kan läsa vilket det är, och artikel 11 i dataskyddsförordningen låter oss då avslå en begäran om ett visst meddelande. Ger du oss ett sätt att hitta det, till exempel servern och tiden, tittar vi på det. Den som skrev det kan radera det för alla i konversationen, och dess chiffertext försvinner som för vilket annat meddelande som helst. För ett meddelande som blir kvar när skribenten raderat kontot finns det ingen som kan radera det ett och ett.",
          pick(rightsList, "**Begränsning"),
          pick(rightsList, "**Invändning"),
          pick(rightsList, "**Återkalla samtycke"),
        ],
        rightsBase[1],
      ],
    },
    "Clerk och delat ansvar": {
      title: "Clerk och delat ansvar",
      blocks: [
        "Clerk (USA) sköter inloggningen åt oss som personuppgiftsbiträde, under ett personuppgiftsbiträdesavtal. Ansvaret är delat:",
        [
          "**Clerk har inloggningen:** e-postadress, namn, inloggning med Google och dina sessioner. TheCords eget andra steg finns inte hos Clerk.",
          "**Vi har appens uppgifter:** servrar, medlemskap och chiffertext, och kopplingen till din person hos Clerk: Clerks id, som vi sparar med e-postadressen och namnet vi kopierade när ditt konto skapades.",
          "**När du raderar även den gemensamma inloggningen** raderar vi dig hos Clerk. Raderar du bara dina uppgifter på TheCord har Clerk kvar din inloggning. Mer om hur Clerk hanterar uppgifter finns i [Clerks integritetspolicy](clerk).",
        ],
        "När du loggar in med Google får Google veta att du loggar in i vår inloggningstjänst och lämnar ditt namn och din e-postadress till Clerk. Google hanterar det enligt sin egen integritetspolicy.",
        "Clerk laddas på inloggningssidan, på inbjudningssidan och medan du är inloggad, och inte på sidor du bara läser. Själva chatten körs på en adress utan Clerk-skript (se Cookies och lagring i webbläsaren). Din webbläsare kontaktar Clerks värdar `clerk.konradsystems.se`, `cdn.protect.clerk.com` och `*.client.protect.clerk.com` (inloggning och skydd mot missbruk), och medan du är inloggad också `img.clerk.com` (din profilbild). Clerk får därför din IP-adress och tekniska signaler från din webbläsare på de sidorna. Clerk ser att du loggar in, och aldrig ett meddelande. Den rättsliga grunden för skyddet mot missbruk är berättigat intresse, artikel 6.1 f: att hålla inloggningen säker mot automatiska attacker. Du kan invända, se Dina rättigheter.",
        "Clerk finns i USA. Enligt Clerk bygger överföringen på EU–USA-ramverket för dataskydd (Data Privacy Framework), som Clerk är certifierat enligt, och på EU:s standardavtalsklausuler i dess personuppgiftsbiträdesavtal. Om ramverket slutar gälla finns klausulerna kvar. Du kan få en kopia av klausulerna genom att skriva till [contact@konradsystems.se](mail).",
        "Ett Clerk-konto som raderas och skapas på nytt med samma e-postadress är ett nytt konto i TheCord. Det kopplas aldrig till det gamla, och det som de gamla enheterna hade följer inte med.",
      ],
    },
    "Drift och loggar": {
      title: "Drift och loggar",
      blocks: [
        "Vi kör TheCord på en server i Tyskland (Nürnberg) hos Hetzner Online GmbH, som är personuppgiftsbiträde enligt ett personuppgiftsbiträdesavtal. Konrad Dahl administrerar servern. Servrar, medlemskap och chiffertext ligger i databasen där och skickas inte till någon annan tjänst.",
        "Som webbtjänster brukar göra loggar vår webbserver varje anrop utom anrop till en inbjudningslänk: tid, IP-adressen med sista delen borttagen (en IPv4-adress behåller sina tre första tal, en IPv6-adress sina tre första grupper), vilket värdnamn som efterfrågades, metod, sidans adress utan frågedel, svarskod, storlek och svarstid. Inga rubriker, cookies eller innehåll loggas. Loggen används för att upptäcka och utreda missbruk och attacker, och den raderas efter högst 24 timmar.",
        "Domänens namnposter, som talar om för en enhet vilken adress tjänsten har, finns hos Cloudflare, Inc. (USA), som är vårt personuppgiftsbiträde för det enligt ett personuppgiftsbiträdesavtal. Anrop från din enhet till TheCord själv går inte via Cloudflare: de går direkt till vår server i Tyskland, så inga meddelanden passerar den. Undantaget är inloggningen: den inloggningsadress som din enhet kontaktar (clerk.konradsystems.se) drivs av Clerk bakom Cloudflares nätverk, så Cloudflare för den trafiken vidare som en del av Clerks tjänst. Cloudflares namnservrar ser namnet som efterfrågades och adressen till den DNS-resolver som frågade, och en resolver kan skicka vidare en förkortad form av din egen adress. Enligt Cloudflare bygger överföringen till USA på EU–USA-ramverket för dataskydd (Data Privacy Framework), som Cloudflare är certifierat enligt, och på EU:s standardavtalsklausuler. Du kan få en kopia av klausulerna genom att skriva till [contact@konradsystems.se](mail).",
        "Mejl du skickar till [contact@konradsystems.se](mail) tas emot av Cloudflares e-postdirigering (USA) och levereras till en brevlåda hos Google (USA), som Google driver enligt sin egen integritetspolicy. Google och Cloudflare är certifierade enligt EU–USA-ramverket för dataskydd (Data Privacy Framework).",
        "Servern säkerhetskopieras: databasen varje natt och hela servern varje dag hos Hetzner. Hur länge loggen och kopiorna sparas står under Hur länge vi sparar uppgifterna.",
      ],
    },
    "Cookies och lagring i webbläsaren": {
      title: "Cookies och lagring i webbläsaren",
      blocks: [
        ...sectionOf(base.privacy, "Cookies och lagring i webbläsaren").blocks,
      ],
    },
    "Ändringar": {
      title: "Ändringar",
      blocks: [
        ...sectionOf(base.privacy, "Ändringar").blocks,
        "29 december 2026: vi har rättat policyn så att den stämmer med vad appen gör. Förlorar du alla enheter är din meddelandehistorik borta, även om du har kvar återställningsnyckeln. Dataexporten innehåller inte dina krypterade meddelanden, och det finns ännu ingen knapp som sparar dem till en fil. Appen kan ännu inte skicka oss en signerad kopia av ett krypterat meddelande. Vi har också lagt till uppgifter som saknades om aviseringar till en stängd webbläsare, cookies, filer, gamla direktmeddelanden, mejl till oss och begäranden från myndigheter.",
        "30 december 2026: samtal är nu end-to-end-krypterade, och det står i policyn. Där står också vad servern fortfarande ser av ett samtal, och att alla medlemmar i en server har nycklarna till samtalen där.",
      ],
    },
  },
  after: {
    "Vem som ser vad": [
      {
        title: "Vad krypteringen skyddar, och vad den inte gör",
        blocks: [
          "TheCord är end-to-end-krypterat. Textmeddelanden, svar, redigeringar, reaktioner, raderingar, filer och ljudet i samtal krypteras på din enhet innan de lämnar den, med nycklar från MLS (RFC 9420, i ett bibliotek som körs i din webbläsare). Nycklarna finns på enheterna hos personerna i en konversation. Vi har ingen huvudnyckel, och ingen, Konrad Dahl inte heller, kan läsa ett meddelande, öppna en fil eller avlyssna ett samtal från servern eller dess säkerhetskopior. Ett samtal har samma nycklar som hela servern det hålls i, inte egna för dem som är med i samtalet (se Röst och LiveKit).",
          [
            "**Förlorade enheter, förlorad historik.** Förlorar du alla enheter är din meddelandehistorik borta och vi kan inte få tillbaka den, även om du har kvar återställningsnyckeln. Nyckeln återställer din identitet, så att de du pratar med fortsätter lita på dig; den återställer inte meddelanden. Det bekräftar du när du sätter upp din första enhet.",
            "**Ingen tidigare historik för nya medlemmar.** En person som går med ser bara det som skickas därefter. En enhet du lägger till börjar också tom; för direktmeddelanden kan du be den hämta din historik från en av dina enheter som har den, och bara du kan godkänna det, på den enheten.",
            "**Ingen dold åtkomst.** Ägare, moderatorer och vi har inget extra sätt att läsa. De agerar på det folk rapporterar till dem.",
            "**De gamla meddelandena är inte alla borta än.** Meddelanden och filer som hade sparats läsbart innan krypteringen slogs på finns kvar läsbara för oss tills de rensas: ägaren till en server växlar den till krypterad och rensar den sedan, och rensningen raderar dem. Inget nytt sparas på det sättet. Databasen och disken kan behålla spår av det som rensats tills utrymmet används igen, och kopiorna som gjordes före en rensning innehåller de gamla meddelandena tills de går ut, inom 14 dagar. Direktmeddelanden har ingen rensning: ett gammalt läsbart meddelande finns kvar tills båda kontona är borta. Skriv till oss om du vill få ett av dina borttaget.",
            "**Storlek.** TheCord är gjort för upp till 100 medlemmar i en server och 10 personer i ett röstrum.",
          ],
          "**Gränsen för en webbklient.** Koden som krypterar levereras till din webbläsare av vår server varje gång du öppnar sidan, så en server som ville kunde skicka dig ändrad kod som ger bort dina nycklar. Vi gör det svårt och lätt att upptäcka: chatten körs på en egen adress (chat.thecord.konradsystems.se) som inte laddar något skript från andra, under en sträng innehållspolicy; varje version publicerar en signerad lista över hashvärdet för varje fil; en service worker håller fast vid den version du har; och vem som helst kan bygga en version på nytt från den publika källkoden och jämföra. Det fångar en ändring för dem som kontrollerar, och hindrar den inte för dem som inte gör det: du litar fortfarande på sidan du får, på ett sätt som du inte skulle lita på ett program du installerat och kontrollerat själv.",
          "End-to-end-kryptering döljer inte vem som pratar med vem och när. Det är nästa avsnitt.",
        ],
      },
      {
        title: "Vad servern fortfarande ser",
        blocks: [
          "Det här är vad servern kan se eller sparar, och som vi, som driver den, kommer åt. Det säger att du använder TheCord och med vem, och inte vad du säger.",
          [
            "**Medlemskap:** vilka konton som är med i vilka servrar och konversationer, med sina roller, och när de gick med.",
            "**Namn och bilder:** ditt namn, namn och beskrivningar på servrar och kanaler, kanalämnen, vilka kanaler som är privata och vem som får läsa dem, profilbilder och serverikoner. De är inte krypterade.",
            "**Närvaro och skrivning:** om du är online, inaktiv eller skriver, medan du är ansluten. Bara i minnet.",
            "**Läsmarkörer:** i en server, hur långt du har läst i varje kanal.",
            "**Tid och storlek:** att ett krypterat meddelande eller en fil av en viss storlek kom in i en viss grupp vid en viss tid, att dina enheter hämtade det och hur långt var och en av dem har kommit. Anropet kommer från ditt inloggade konto, så servern ser vem som skickar i det ögonblick det sker, även om den inte sparar avsändaren med meddelandet. För en fil sparar den kontot som laddade upp den.",
            "**Samtal:** vem som är i vilket röstrum och när, vem som har stängt av mikrofonen eller ljudet, och hur stora ljudpaketen är och när de skickas. Inte vad som sägs.",
            "**Enheter och nyckelbyten:** hur många enheter du har, när du lägger till eller tar bort en och när din nyckellogg ändras.",
            "**Rapporter:** vad en rapport innehåller, som det beskrivs under Vilka uppgifter vi sparar.",
            "**IP-adresser:** webbserverns logg ser dem, och röstservern gör det för ett samtal.",
            "**Databasloggen:** varje fråga som appen eller den driftansvarige skickar till databasen skrivs i en logg, med databaskontot och programmet som skickade den, och utan de värden appen skickar med frågan. Ett värde som skrivs för hand i en fråga loggas så som det skrevs. Loggen raderas automatiskt: varje dag tas loggfiler som är äldre än 31 dagar bort.",
          ],
          "En databasdump eller en säkerhetskopia innehåller det här och chiffertext, och ingen meddelandetext, ingen fil och ingen nyckel till någon av dem.",
        ],
      },
    ],
    "Säkerhetsmejl och Brevo": [
      {
        title: "Röst och LiveKit",
        blocks: [
          "Röst går genom LiveKit, en mediaserver som vi kör själva på samma server hos Hetzner som appen, med sin relästation för dem som sitter på mobildata eller bakom en hemmarouter. Det är programvara vi driver, inte ett annat företag som tar emot dina uppgifter. Den ser IP-adressen för alla i ett rum, vilket rum de är i och när, om deras mikrofon är på, vilken av sina enheter de använder, och hur stora ljudpaketen är och när de skickas. Den kan inte höra samtalet. Ljudet krypteras på din enhet och låses upp på de andras enheter, och varken den här servern eller vi har nycklarna. Nycklarna hör till den server som samtalet hålls i. Därför skulle varje medlems enhet i den servern kunna låsa upp ljudet i ett samtal där, om den fick tag i paketen, även när medlemmen inte är med i samtalet. Appen sparar vilket röstrum du är i och om du har stängt av mikrofonen eller ljudet, så länge du är i rummet, en moderators avstängning tills den hävs, och inget av själva ljudet.",
        ],
      },
    ],
  },
});

const removalBase = sectionOf(base.terms, "Innehåll vi kan ta bort, och hur vi beslutar").blocks as string[];

export const terms: LegalDoc = derive(base.terms, {
  applies: APPLIES,
  description: "Villkoren för att använda TheCord: ditt konto och dina nycklar, innehåll och uppförande, vad vi kan och inte kan göra eftersom allt är krypterat, och vad vi ansvarar för.",
  replace: {
    "Konto och inloggning": {
      title: "Konto och inloggning",
      blocks: [
        ...sectionOf(base.terms, "Konto och inloggning").blocks.slice(0, 2),
        "TheCord är end-to-end-krypterat: dina enheter har nycklarna till dina konversationer, och vi har inga. Du ansvarar för dina enheter och för din återställningsnyckel. Förlorar du alla enheter går din historik förlorad och vi kan inte återställa den, även om du har återställningsnyckeln.",
        ...sectionOf(base.terms, "Konto och inloggning").blocks.slice(2),
      ],
    },
    "Uppförande och moderering": {
      title: "Uppförande och moderering",
      blocks: [
        "Du får inte lägga ut olagligt innehåll, hota eller trakassera andra, skicka skräppost eller försöka ta dig in i konton, servrar eller system som inte är dina. [Riktlinjerna för gemenskapen](guidelines) är en del av de här villkoren och säger mer om vad som inte är tillåtet.",
        "Servrarna modereras av sina ägare och moderatorer. De kan ta bort, bannlysa och tysta medlemmar efter sin roll, godkänna vem som går med, och ägaren kan radera servern. De kan inte läsa det som inte är deras: en konversation går bara att läsa för personerna i den. De agerar på det folk rapporterar till dem och på det de själva ser som medlemmar. Den som bryter mot villkoren kan tas bort eller bannlysas från en server, och vi kan stänga av eller radera konton som missbrukar tjänsten.",
        "Eftersom vi inte kan läsa konversationerna agerar vi på det som rapporteras eller anmäls till oss och på det vi kan se, såsom namn och bilder. Vi kan ta bort en person ur en server, stänga av eller radera ett konto och radera en server. Vi kan inte ta bort ett enskilt meddelande från enheterna hos dem som har det. Vi kan ta bort personen, kontot eller servern som meddelandet hör till, vilket hindrar att det skickas vidare till någon annan. Vi kan inte nå en kopia som redan finns på någons enhet.",
      ],
    },
    "Innehåll vi kan ta bort, och hur vi beslutar": {
      title: "Innehåll vi kan ta bort, och hur vi beslutar",
      blocks: [
        removalBase[0],
        "**Vem som beslutar.** I en server beslutar dess ägare och moderatorer, enligt sina roller, och den som driver TheCord beslutar för hela tjänsten. Meddelanden, filer och samtal är end-to-end-krypterade, och vi kan varken läsa eller höra dem. Vi kan se namn, beskrivningar, ämnen, bilder och vem som är medlem i vad. Eftersom vi inte kan läsa konversationerna agerar vi på det som rapporteras eller anmäls till oss och på det vi kan se, såsom namn och bilder.",
        `${removalBase[2]} Vi kan inte ta bort ett enskilt meddelande från enheterna hos dem som har det. Vi kan ta bort personen, kontot eller servern som meddelandet hör till, vilket hindrar att det skickas vidare till någon annan. Vi kan inte nå en kopia som redan finns på någons enhet.`,
        removalBase[3],
      ],
    },
    "Ditt innehåll": {
      title: "Ditt innehåll",
      blocks: [
        "Det du skriver är ditt. Eftersom det krypteras på din enhet kan vi inte läsa det, och du ger oss ingen rätt att göra det. Du ger oss den rätt vi behöver för att spara det som chiffertext och lämna det vidare till medlemmarna i den konversation där du skrev det, så att de kan läsa det på sina enheter. Du ansvarar för att du får lägga ut det du skriver. Rätten gäller så länge chiffertexten finns. Raderar du ett meddelande upphör den för det meddelandet. Raderar du ditt konto ligger dina meddelanden kvar utan koppling till dig, och rätten gäller för dem tills konversationen eller servern raderas.",
        "När du rapporterar låter du oss läsa det du skriver i rapporten och spara det med den, som [integritetspolicyn](privacy) beskriver. En rapport om ett meddelande som vi fortfarande kan läsa sparar också en kopia av texten. När någon rapporterar dig kan det de berättar eller citerar för oss innehålla det du har skrivit, och vi läser det för rapporten.",
      ],
    },
    "Borttagning och avslut": {
      title: "Borttagning och avslut",
      blocks: [
        "Du kan sluta använda TheCord när som helst genom att radera ditt konto under Inställningar. Vad som då händer med dina uppgifter beskrivs i [integritetspolicyn](privacy). Ägare och moderatorer kan ta bort medlemmar ur sina servrar och bannlysa eller tysta medlemmar, och vi kan radera servrar och konton som bryter mot de här villkoren. Håller du inte med om ett beslut, se Innehåll vi kan ta bort, och hur vi beslutar.",
      ],
    },
    "Tjänsten i befintligt skick": {
      title: "Tjänsten i befintligt skick",
      blocks: [
        "TheCord är ett personligt projekt och tillhandahålls i befintligt skick, utan garantier för att tjänsten alltid är tillgänglig, felfri eller lämpar sig för ett visst ändamål. Vi kan ändra eller avsluta den, och uppgifter kan gå förlorade. Förlorar du alla enheter går din historik förlorad och vi kan inte återställa den, även om du har återställningsnyckeln. Spara en egen kopia av det som är viktigt för dig; det går ännu inte att exportera krypterade meddelanden till en fil.",
      ],
    },
    "Ändringar": {
      title: "Ändringar",
      blocks: [
        ...sectionOf(base.terms, "Ändringar").blocks,
        "29 december 2026: vi har rättat villkoren så att de stämmer med vad appen gör. Förlorar du alla enheter går din historik förlorad, även om du har återställningsnyckeln. Det går ännu inte att exportera krypterade meddelanden till en fil, och en rapport innehåller ännu ingen signerad kopia av meddelandet. Riktlinjerna, som är en del av villkoren, säger nu hur vi agerar på en rapport utan en sådan.",
        "30 december 2026: villkoren säger nu att samtal är end-to-end-krypterade, precis som meddelanden och filer. Inget av det du har godkänt har ändrats, så ingen behöver godkänna villkoren igen.",
      ],
    },
  },
});

export const guidelines: LegalDoc = derive(base.guidelines, {
  applies: APPLIES,
  description: "Vad som inte är tillåtet på TheCord, vad serverns ägare och moderatorer gör och vad som händer när reglerna bryts, i en tjänst där vi inte kan läsa konversationerna.",
  replace: {
    "Vad som inte är tillåtet": {
      title: "Vad som inte är tillåtet",
      blocks: [
        blockAt(sectionOf(base.guidelines, "Vad som inte är tillåtet").blocks, 0, "Inget av det här är tillåtet"),
        [
          pick(guidelineList, "**Olagligt innehåll:**"),
          pick(guidelineList, "**Hot och trakasserier:**"),
          pick(guidelineList, "**Hat:**"),
          "**Sexuellt innehåll som rör barn:** allt sådant innehåll, i vilken form det än är. Vi kan inte se in i en krypterad konversation för att ta bort det, så vi agerar på rapporter och anmälningar. Vi väger dem tillsammans med annat vi vet, och kommer vi fram till att innehållet finns där tar vi bort kontot och servern det hör till och kan polisanmäla det.",
          pick(guidelineList, "**Skräppost och bedrägerier:**"),
          pick(guidelineList, "**Spridning av privata uppgifter (doxxning):**"),
          pick(guidelineList, "**Att utge sig för någon annan:**"),
          pick(guidelineList, "**Angrepp på konton och servrar:**"),
        ],
      ],
    },
    "Vad ägare och moderatorer gör": {
      title: "Vad ägare och moderatorer gör",
      blocks: [
        "Servrarna modereras av sina ägare och moderatorer, som [villkoren](terms) säger. En ägare kan ta bort, bannlysa och tysta medlemmar, godkänna vem som går med och radera servern. En moderator kan göra detsamma mot gäster. De läser bara det de är medlemmar i, som alla andra: ingen roll har ett sätt att läsa det som inte är deras. Vi förväntar oss att de:",
        [
          "agerar mot innehåll som bryter mot riktlinjerna genom att ta bort den som lade ut det ur servern, och anmäler det till oss när det är olagligt",
          pick(ownerList, "tillämpar reglerna"),
          "anger en sann orsak när de bannlyser eller tystar någon, som personen läser; varje orsak sparas i serverns modereringslogg",
          pick(ownerList, "ger moderatorrollen"),
          pick(ownerList, "lämnar vidare till oss"),
        ],
        "En ägare ansvarar för sin server. Om överträdelser får stå kvar i en server kan vi radera servern, som villkoren tillåter.",
      ],
    },
    "Vad som händer när reglerna bryts": {
      title: "Vad som händer när reglerna bryts",
      blocks: [
        "Ägare och moderatorer kan ta bort, bannlysa eller tysta personen i sin server. Vi kan stänga av eller radera kontot för den som missbrukar tjänsten, och radera servrar som bryter mot villkoren. Varken de eller vi kan radera ett enskilt meddelande från enheterna hos dem som har det.",
        blockAt(sectionOf(base.guidelines, "Vad som händer när reglerna bryts").blocks, 1, "Hur hårt vi agerar"),
        blockAt(sectionOf(base.guidelines, "Vad som händer när reglerna bryts").blocks, 2, "Tycker du att ett beslut"),
      ],
    },
    "Ser du något som bryter mot reglerna": {
      title: "Ser du något som bryter mot reglerna",
      blocks: [
        "Rapportera det från appen: tryck på de tre prickarna vid medlemmen, i medlemslistan eller i fältet överst i konversationen, välj en orsak och skriv i din rad vad som hänt. Du kan också skriva till [contact@konradsystems.se](mail) och citera meddelandet. Appen kan ännu inte skicka oss en signerad kopia av ett krypterat meddelande. Läs vad en rapport skickar, och hur länge vi sparar den, på sidan [Rapportera ett problem](report). Innehåll som du tycker är olagligt kan du också anmäla på [Anmäl innehåll](notice).",
      ],
    },
  },
});

const reportBase = (title: string) => sectionOf(base.report, title);

export const report: LegalDoc = derive(base.report, {
  applies: APPLIES,
  description: "Så rapporterar du missbruk, olagligt innehåll eller ett säkerhetsproblem på TheCord, vad en rapport skickar till oss, hur länge vi sparar den och vad vi gör med den.",
  replace: {
    "Rapportera missbruk eller olagligt innehåll": {
      title: "Rapportera missbruk eller olagligt innehåll",
      blocks: [
        "Vid en vanlig regelöverträdelse i en server kan serverns ägare eller moderatorer ofta agera snabbast. Skriv till oss när innehållet är olagligt, när det rör hot eller barn, när moderatorerna inte agerar eller när det är ägaren som är problemet.",
        "Vi kan inte läsa konversationerna, så vi kan inte kontrollera en beskrivning eller skärmbild mot själva meddelandet. Skicka den ändå: skriv vem, var och när. Vi väger den tillsammans med annat vi vet. Att skriva till oss är sättet att berätta om en server, en person eller en bild eller ett namn, som inte är krypterade. Skriv till [contact@konradsystems.se](mail) och ta med:",
        [
          "serverns namn",
          "inbjudningslänken till servern, eller personens visningsnamn",
          "en beskrivning av vad som hände och varför du tycker att det bryter mot [riktlinjerna för gemenskapen](guidelines) eller [villkoren](terms)",
        ],
        CHILD_ABUSE_WARNING,
        "Sidan [Anmäl innehåll](notice) säger vad en anmälan om olagligt innehåll bör innehålla, vad vi gör med den och hur du säger emot ett beslut.",
      ],
    },
    "Rapportera i TheCord": {
      title: "Rapportera i TheCord",
      blocks: [
        "Du kan rapportera en person utan att lämna appen. Tryck på de tre prickarna vid en medlem i medlemslistan eller i fältet överst i en konversation. Ett enskilt krypterat meddelande går inte att rapportera i appen: rapportera den som skrev det och berätta på din rad vad som stod, var och när.",
        [
          "**Vad den skickar.** En rapport om en person skickar oss vem du rapporterar, servern om du rapporterar från en, din orsak och din rad. Den tar inget ur konversationen på egen hand. En rapport som görs med flaggan anger också meddelandet, och vi sparar en kopia av texten.",
          "**Vem som läser den.** En rapport om ett meddelande eller en medlem i en server går till den serverns ägare och moderatorer, på en egen sida. De ser vem som rapporterade, orsaken, din rad och, för ett flaggat meddelande, dess text. En rapport om ett direktmeddelande, eller om en person du bara mött i en konversation, går till den som driver TheCord och till ingen annan.",
          "**Den du rapporterar** får inte se din rapport och får inte veta vem som gjorde den. Om en ägare eller en moderator bannlyser eller tystar personen läser personen orsaken. En rapport om en moderator eller en ägare visas inte för den personen.",
        ],
        "Att skriva till oss är fortfarande vägen när innehållet är olagligt, när det handlar om hot eller barn, när moderatorerna inte agerar eller när ägaren är problemet.",
      ],
    },
    "Rapportera ett direktmeddelande": {
      title: "Rapportera ett direktmeddelande",
      blocks: [
        "Bara de två personerna i ett direktmeddelande kan läsa det, så en servers ägare och moderatorer kan inte agera på ett, och inte vi heller utan din hjälp. Rapportera personen med de tre prickarna i fältet överst i konversationen och skriv vad som hänt, eller skriv till [contact@konradsystems.se](mail) och citera meddelandet. Vi tittar aldrig på resten av en konversation. Vill du berätta mer, skriv till [contact@konradsystems.se](mail) och ta med:",
        [
          "den andra personens visningsnamn, och namnet på en server ni båda tillhör",
          "ungefär när meddelandet skickades",
          "en beskrivning av vad som hände och varför du tycker att det bryter mot [riktlinjerna för gemenskapen](guidelines) eller [villkoren](terms)",
        ],
        "Vi kan inte läsa konversationerna, så vi kan inte kontrollera en beskrivning eller skärmbild mot själva meddelandet. Skicka den ändå: skriv vem, var och när. Vi väger den tillsammans med annat vi vet.",
        CHILD_ABUSE_WARNING,
        blockAt(reportBase("Rapportera ett direktmeddelande").blocks, 3, "Du kan också stoppa meddelandena själv."),
      ],
    },
    "Vad vi gör med en rapport": {
      title: "Vad vi gör med en rapport",
      blocks: [
        "Vi läser varje rapport, tittar på personen och servern den pekar på och på den text ur ett meddelande som den kan innehålla, och beslutar vad som ska göras enligt [villkoren](terms) och [riktlinjerna](guidelines): ta bort en medlem ur en server, stänga av eller radera ett konto eller radera en server. Vi kan skriva tillbaka och be om fler uppgifter. Vi kan inte radera det enskilda meddelandet från de enheter som har det.",
        "TheCord drivs av en person, så vi kan inte lova hur snabbt vi svarar.",
      ],
    },
  },
  after: {
    "Vad vi gör med en rapport": [
      {
        title: "Hur länge vi sparar en rapport",
        blocks: [
          [
            "**Själva rapporten** (vem som rapporterade, vem som rapporterades, orsaken, din rad, tiden, vem som hanterade den och, för ett flaggat meddelande, kopian av texten) sparas så länge servern finns; en rapport utanför en server tills den som driver TheCord har hanterat den och tar bort den. Kopian av texten raderas tidigare om serverns gamla meddelanden rensas.",
          ],
          "Där lagen kräver att vi sparar eller lämnar ut något längre gör vi det lagen kräver. Frågor om en rapport går till [contact@konradsystems.se](mail).",
        ],
      },
    ],
  },
});

export const notice: LegalDoc = {
  ...base.notice,
  applies: APPLIES,
  description: "Så berättar du för oss om olagligt innehåll på TheCord, vad en anmälan bör innehålla, vad vi kan och inte kan göra i en krypterad tjänst och hur du säger emot.",
  sections: base.notice.sections.map((section) =>
    section.title === "Vad vi kan se"
      ? {
          title: "Vad vi kan se",
          blocks: [
            "Meddelanden, filer och samtal är end-to-end-krypterade, och vi kan varken läsa eller höra dem. Vi kan se namn, beskrivningar, ämnen, bilder och vem som är medlem i vad. Vi kan inte läsa konversationerna, så vi kan inte kontrollera en beskrivning eller skärmbild mot själva meddelandet. Skicka den ändå: skriv vem, var och när. Vi väger den tillsammans med annat vi vet.",
            CHILD_ABUSE_WARNING,
            "Det vi då kan göra är att ta bort en person ur en server, stänga av eller radera ett konto eller radera en server. Vi kan inte radera det enskilda meddelandet från de enheter som har det. Vi kan ta bort personen, kontot eller servern som meddelandet hör till, vilket hindrar att det skickas vidare till någon annan. Vi kan inte nå en kopia som redan finns på någons enhet.",
          ],
        }
      : section.title === "Vem du berättar för"
        ? {
            title: "Vem du berättar för",
            blocks: [
              blockAt(section.blocks, 0, "Skriv till"),
              "Vid en vanlig regelöverträdelse i en server kan ägaren eller moderatorerna ofta agera snabbast, och du kan rapportera en person i appen, som [Rapportera ett problem](report) beskriver. Den här sidan är till för innehåll som du tycker är olagligt.",
            ],
          }
        : section,
  ),
};
