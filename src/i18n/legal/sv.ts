import type { LegalDoc } from "../dictionary";

/**
 * De svenska juridiska texterna, som visas på de juridiska sidorna. De har samma avsnitt, stycken och listlängder som de
 * engelska i ./en.ts. Ett block är ett stycke (en sträng) eller en punktlista (en lista av strängar); se LegalDoc.
 */
export const APPLIES = "Gäller från 2026-12-29";
/** The privacy policy has a date of its own: a change to it alone asks nobody to accept again. */
export const PRIVACY_APPLIES = "Gäller från 2027-01-01";

/** Intill varje uppmaning att skicka oss något: att inneha eller titta på en sådan bild är i sig ett brott. */
const CHILD_ABUSE_WARNING = "Skicka aldrig bilder, filmer eller filer som visar sexuella övergrepp mot barn, inte heller som skärmbild för att bevisa något. Skriv var de finns. Du kan också tipsa polisen (114 14) eller ECPAT:s hotline (ecpat.se/hotline).";

export const privacy: LegalDoc = {
  title: "Integritetspolicy",
  description: "Vad TheCord sparar om dig, vad servern fortfarande kan se i den krypterade tjänsten, varför, hur länge och hur du exporterar eller raderar det.",
  applies: PRIVACY_APPLIES,
  sections: [
    {
      title: "I korthet",
      blocks: [
        [
          "TheCord är end-to-end-krypterat. Meddelanden och filer krypteras på din enhet, och bara personerna i en konversation kan läsa dem. Det kan inte Konrad Dahl, och inte heller den som kommer över servern eller dess säkerhetskopior. Sidan som håller nycklarna levereras av vår server varje gång; se Gränsen för en webbklient under Vad krypteringen skyddar, och vad den inte gör.",
          "Nycklarna finns på dina enheter. Förlorar du alla enheter är din historik borta och vi kan inte få tillbaka den, även om du har kvar återställningsnyckeln.",
          "Servern ser fortfarande vem som är med i vilken konversation, när något skickas och ungefär hur stort det är, ditt namn och din bild, och servrars beskrivningar och kanalers ämnen. Namnen på en server och dess kanaler kan den läsa bara tills ägarens enhet har krypterat dem. Den ser inte vad du skriver.",
          "Inloggningen går via Clerk (USA), och domänens namnposter finns hos Cloudflare (USA). Säkerhetsmejl skickas av Brevo (Frankrike). Servern står i Tyskland.",
          "Du kan ladda ner dina uppgifter och radera ditt konto under Inställningar. Du kan klaga hos Integritetsskyddsmyndigheten (IMY) på [imy.se](imy).",
        ],
        "**Din rätt att invända.** När vi behandlar dina uppgifter för att det ligger i vårt berättigade intresse kan du när som helst invända. Vi slutar då, om vi inte kan visa tvingande skäl som väger tyngre än ditt intresse (artikel 21 i dataskyddsförordningen). Skriv till [contact@konradsystems.se](mail). Detaljerna finns under Varför vi behandlar uppgifterna och Dina rättigheter.",
        "Resten av sidan säger samma sak i detalj.",
      ],
    },
    {
      title: "Personuppgiftsansvarig och kontakt",
      blocks: [
        "TheCord är en liten social plattform för slutna grupper. Konrad Dahl driver den som privatperson och är personuppgiftsansvarig för uppgifterna i tjänsten.",
        "Den enda adressen för allt är [contact@konradsystems.se](mail): frågor om personuppgifter, begäran om att få dina uppgifter rättade, utlämnade eller raderade, anmälningar om olagligt innehåll (se [Anmäl innehåll](notice)) och frågor från myndigheter. Vi svarar på svenska eller engelska.",
      ],
    },
    {
      title: "Vilka uppgifter vi sparar",
      blocks: [
        [
          "**Konto:** din e-postadress och ditt namn, som vi kopierar från Clerk när ditt konto skapas, vid det första du sparar: när du börjar lägga upp ditt andra steg (saknas namnet använder vi delen av e-postadressen före @), Clerks id för dig och tidpunkten då kontot skapades.",
          "**Andra steget:** om du slår på en autentiseringsapp, dess hemlighet (lagrad krypterad) och dina reservkoder (lagrade bara som enkelriktade hashvärden, så vi kan inte läsa dem). För varje nyckel (passkey) du registrerar: namnet du gav den, dess nyckel-id och publika nyckel, en räknare, hur den ansluter, om den kan säkerhetskopieras och om den erbjuder PRF-funktionen, med tiderna den lades till och senast användes. Vi sparar inget telefonnummer: TheCord skickar inga sms.",
          "**Godkännande av villkoren:** vilken version av användarvillkoren du godkände och när du gjorde det. Vi sparar det som bevis på att du godkände dem, och ber dig godkänna på nytt när villkoren ändras.",
          "**Servrar och kanaler:** serverns namn, dess beskrivning och ikon om den har sådana, dess inbjudningskod, om gäster får skriva och när den skapades; för varje kanal dess namn, plats i listan, ämne om den har ett, om den är privat och, för en privat kanal, vem som får läsa den. Namnen kommer till oss i läsbar form när en server skapas. När ägaren sedan öppnar servern krypterar ägarens enhet dem, och från och med då har vi namnen, även på kanaler som skapas senare, bara i krypterad form. Resten är inte krypterat: servern behöver det för att fungera.",
          "**Medlemskap:** vilka servrar du är med i, din roll i varje (ägare, moderator eller gäst) och när du gick med.",
          "**Inbjudningar och förfrågningar om att gå med:** en inbjudningslänk har en hemlig kod, servern den öppnar, vem som gjorde den, när den går ut, hur många gånger den får användas och har använts, och om den har dragits tillbaka. Serverns namn på inbjudans kort förseglas på enheten hos den som gjorde länken, under en nyckel som stannar i den del av adressen som kommer efter # och aldrig når oss. Varje ny medlem i en server godkänns av serverns ägare eller moderatorer, så när du går med via en länk sparas din förfrågan om att gå med, med servern, ditt konto och tidpunkten. En godkänd förfrågan raderas när medlemmen läggs till. En avslagen förfrågan sparas, med vem som avslog den och när, och visas fortfarande för dig som väntande, så att samma förfrågan inte kan göras om.",
          "**Inloggningssätt:** en kopia av om ditt konto har ett andra steg och reservkoder, och id:n för dina passkeys, så som Clerk angav dem vid din senaste inloggning. Vi sparar den för att kunna se när något läggs till eller tas bort och berätta det för dig.",
          "**Meddelanden, svar, redigeringar, reaktioner och filer, som chiffertext:** för varje sådant har servern en krypterad klump bytes, gruppen den hör till, dess nummer i gruppen, tidpunkten då den kom in och dess storlek (avrundad uppåt till ett fast steg, så storleken säger lite). Servern har inte texten, slaget (ett meddelande, en redigering, en radering, en reaktion), en fils namn eller typ, och ingen nyckel. En fil sparas krypterad och utfylld till en av några få standardstorlekar, och med den sparar vi vilket konto som laddade upp den, vilken konversation eller kanal den lades i, när den laddades upp och när meddelandet med den skickades. Vilket konto som skickade ett meddelande känner servern till medan anropet görs, och det sparas inte med meddelandet. När du nämner någon i en kanal, eller svarar på någons meddelande, talar din enhet också om för servern vem det är, så att personen kan få en avisering. Servern använder det medan den tar emot meddelandet och sparar det inte. Den får inte veta vad du skrev, eller om det var ett omnämnande eller ett svar. Webbserverns logg sparar i högst 24 timmar tid, adress med sista delen borttagen och sida för varje anrop, så under den tiden kan den visa att ett anrop kom från ett nätverk när ett meddelande kom in.",
          "**Enheter och nycklar:** för var och en av dina enheter dess id, dess certifikat (din identitets publika nyckel och en signatur över enhetens publika nyckel; din identitet är din egen uppsättning nycklar, och det är så de du pratar med vet att det är du), de engångsnycklar den har publicerat så att andra kan lägga till den i en konversation, de commits och välkomstmeddelanden som lägger till och tar bort enheter (krypterade till de enheter de gäller) och en signerad logg över ändringarna i din lista över enheter. Det är publika nycklar och signaturer: ingen privat nyckel lämnar din enhet. För varje enhet och varje konversation den är med i sparar vi också hur långt den har hämtat (numret på det senaste meddelandet och på den senaste ändringen av gruppen), så att vi vet vad som kan raderas. En ny enhets begäran om att få gå med sparas i tio minuter.",
          "**Återställning:** återställningsblobben, som är din identitetsnyckel förseglad i din webbläsare under återställningsnyckeln (den nyckeln har vi aldrig, så blobben kan inte öppnas här), ett hashvärde av ett bevis som släpper den, tidpunkten då du bekräftade varningen om förlorade enheter och nycklar, antalet felaktiga försök och tidpunkten då en spärr upphör.",
          "**Bilder:** en profilbild om du har valt en, och en serverikon, en serverbeskrivning och ett kanalämne om du äger en server. Bilden sparas på serverns disk under ett slumpmässigt namn; i databasen sparar vi det namnet, typen som den framgår av filens innehåll (PNG, JPEG, GIF eller WebP, högst 2 MB) och storleken. En beskrivning (högst 240 tecken) och ett ämne (högst 120) är vanlig text som sparas med servern och kanalen.",
          "**Läsmarkörer och närvaro:** hur långt du har läst i en kanal eller en konversation sparas på dina enheter och skickas mellan dem som ett krypterat meddelande. Servern ser bara att något kom in. Om du är online, inaktiv eller skriver hålls i den körande serverns minne medan du är ansluten och skrivs aldrig till databasen eller säkerhetskopiorna.",
          "**Röst:** vilket röstrum du är i, och om du har stängt av mikrofonen eller ljudet, så länge du är i rummet. Själva ljudet är end-to-end-krypterat och sparas inte.",
          "**Moderering:** när en ägare eller moderator bannlyser eller tystar en medlem, tar bort en medlem, eller ägaren ändrar en medlems roll, lämnar över servern till en annan medlem, gör en ny inbjudningskod eller startar om en trasig krypterad grupp, skriver servern en post i sin modereringslogg: vad som gjordes, vem som gjorde det, vem det gällde, orsaken som angavs och tidpunkten (och, för en tystning, hur länge den varar, och för en ändrad roll, vilken roll). En bannlysning sparar också vilken roll personen hade, så att den kan hävas enligt samma regler, och en tystning sparar när den upphör. Loggen innehåller ingen meddelandetext.",
          "**Avstängning:** om vi stänger av ditt konto sparar vi när det skedde, när avstängningen upphör om den har ett slut, och orsaken, som du får läsa när du loggar in. Varje gång vi stänger av ett konto eller häver en avstängning skriver vi också en post med vad som gjordes, orsaken, slutet och tidpunkten. Raderar du kontot medan det är avstängt sparar vi en kod som är gjord av ditt Clerk-id med en hemlig nyckel, tillsammans med kontots nummer, datumen och orsaken.",
          "**Blockeringar:** när du blockerar någon sparar vi de två kontona och tidpunkten.",
          "**Rapporter:** appen har ännu ingen knapp som skickar oss en signerad kopia av ett krypterat meddelande. Kommer en sådan till oss kontrollerar vi signaturen och sparar bevisningen i 90 dagar. Så länge rapporten finns sparar vi vem som rapporterade, vem som rapporterades, servern det gäller om det finns någon, för en rapport om ett meddelande gruppen och dess nummer i gruppen, orsaken du valde i listan, din egen rad om du skrev en (högst 300 tecken), tidpunkten, vem som hanterade den och när, och ett åtagande (commitment): ett hashvärde av det signerade meddelandet och nyckelloggens topp, som inte säger något om meddelandet men låter den som ännu har det visa att det är det som rapporterades. En rapport om en person innehåller inget meddelande. Någon annan kopia av texten i ett krypterat meddelande sparar vi inte.",
          "**Aviseringsinställningar:** för varje server och kanal där du har valt att höra allt, bara omnämnanden eller ingenting, det valet.",
          "Slår du på aviseringar till en stängd webbläsare sparar vi webbläsarens pushadress, dess två nycklar och ditt språk tills du stänger av dem eller raderar kontot. När ett meddelande kommer skickar vi en krypterad signal utan avsändare och utan text via webbläsartillverkarens pushtjänst (till exempel Google, Mozilla, Apple eller Microsoft), som ser att en signal gick till din webbläsare och när, och som kan behandla det utanför EU.",
          "**Gränser:** för att ingen ska kunna översvämma tjänsten räknar vi hur många gånger du har öppnat en konversation, valt en profilbild, exporterat dina uppgifter och använt en inbjudan för att gå med i en server under det pågående tidsfönstret (en timme, tio minuter för att gå med). För varje slag finns en rad med ditt konto, tidpunkten då fönstret öppnades och antalet gånger. Hur fort du skickar meddelanden, reagerar, söker och öppnar live-anslutningar räknas i den körande serverns minne och sparas inte. För att ingen ska kunna fylla disken räknar vi också hur mycket krypterad data du har sparat under var och en av de senaste 24 timmarna, som ett antal byte, och hur många gånger din lista över enheter och nycklar har ändrats på ett dygn. En rad säger hur mycket du sparade under en timme, och varken vad eller i vilken konversation.",
        ],
        "TheCord sparar inget lösenord. Loggar du in med e-postadress och lösenord är det Clerk som har lösenordet för vår räkning (se Clerk och delat ansvar). Appen och dess databas innehåller inga positionsuppgifter och inga läsbara IP-adresser. För att ingen skulle kunna översvämma nyhetsbrevsanmälan medan den tog emot adresser räknade vi varje anropares anmälningar under en hash av anroparens nätverksadress, gjord med en hemlig nyckel. Vi behandlar den hashen som en personuppgift, och den tas bort när ett dygn har gått sedan dess timme tog slut; städningen körs när någon nästa gång gör något av det vi räknar under Gränser, så en lugn dag kan det dröja längre. Säkerhetsloggen sparar en enkelriktad hash av varje webbläsares eget id. Webbserverns logg och röstservern ser adresser, som det beskrivs under Drift och loggar och Röst och LiveKit. Vad servern ändå kan se av hur du använder TheCord står under Vad servern fortfarande ser.",
      ],
    },
    {
      title: "Varför vi behandlar uppgifterna",
      blocks: [
        "Vi behandlar uppgifterna för att ge dig tjänsten: ett konto, servrar att skapa och gå med i, roller och chatt mellan medlemmarna, med en markering av det som är nytt för dig. Den rättsliga grunden är avtal enligt artikel 6.1 b i dataskyddsförordningen (GDPR), eftersom behandlingen behövs för att fullgöra [villkoren](terms) mellan dig och oss. Det gäller ditt konto, det andra steget du slår på, servrar, medlemskap, meddelanden, direktmeddelanden, filer, bilder, svar, reaktioner, blockeringar, läsmarkörer, aviseringsinställningar och din förfrågan om att gå med i en server, dina enheter och nycklar, din återställningsblobb, närvaro och skrivindikator, inbjudningslänkar och den historik dina egna enheter skickar varandra.",
        "En del av behandlingen bygger på berättigat intresse enligt artikel 6.1 f. I varje fall har vi vägt vårt intresse mot ditt, och du kan be oss om avvägningen genom att skriva till [contact@konradsystems.se](mail). Intressena är:",
        [
          "**Att hålla tjänsten säker:** webbserverns logg, säkerhetsloggen och mejlet om en ny enhet, gränsräknarna och, för nyhetsbrevsanmälan, hashen av anroparens nätverksadress, hashen av din webbläsares id, databasloggen och Clerks skydd mot missbruk. Vårt intresse är att kunna upptäcka och utreda missbruk och intrång, hindra att någon översvämmar tjänsten och varna dig när något ovanligt händer med ditt konto.",
          "**Att kunna återställa tjänsten efter ett fel:** säkerhetskopiorna.",
          "**Att kunna visa att du godkände villkoren:** uppgiften om vilken version du godkände och när.",
          "**Att hålla ordning i en server:** bannlysningar, tystningar, moderationsloggen och uppgiften om en avslagen förfrågan om att gå med. Intresset är att en servers ägare och moderatorer kan hålla ordning i den, efteråt visa vad som gjordes och varför, och hindra att en person som fått avslag frågar om och om igen.",
          "**Att hålla ordning i tjänsten:** avstängningen av ett konto och våra poster om den. Intresset är att vi kan stoppa den som bryter mot villkoren, och efteråt visa vad vi gjorde och varför. Koden från ett raderat konto sparar vi för att ingen ska komma runt en avstängning genom att radera kontot och logga in igen.",
          "**Att ta hand om rapporter:** en rapport läses för att avgöra om ett meddelande eller en person bryter mot riktlinjerna eller lagen. Beviset som följer med en rapport (det signerade meddelandet och nyckelloggen, som sparas i 90 dagar) och dess åtagande bygger på samma intresse: att kunna agera på en rapport och efteråt visa vad som rapporterades och vad som gjordes. Vårt intresse, och de människors som använder servern, är en plats som är trygg att vara på. Där lagen förpliktar oss att agera på en anmälan om olagligt innehåll (lagen om ansvar för elektroniska anslagstavlor), eller en myndighet har rättslig grund att besluta att vi ska lämna ut något, är grunden rättslig förpliktelse enligt artikel 6.1 c, och det vi kan lämna ut är det den här policyn säger att vi har.",
        ],
        "Godkännandet av villkoren ingår avtalet mellan dig och oss. Det enda som bygger på samtycke (artikel 6.1 a) är adresserna som lämnades i anmälan till nyhetsbrevet innan TheCord öppnade, som beskrivs under Anmälan till nyhetsbrevet.",
        "**Vad du måste lämna.** Att lämna uppgifterna till ett konto är ett villkor i avtalet mellan oss, och ingen lag kräver det. För att skapa ett konto behöver vi din e-postadress, som Clerk kontrollerar när du loggar in; utan den blir det inget konto och vi kan inte ge dig tjänsten. Har du angett ett namn hos Clerk använder vi det, och annars delen av adressen före @. Allt annat kommer av det du själv väljer att göra i tjänsten, till exempel en profilbild, ett andra steg, en server eller ett meddelande. Anmälan till nyhetsbrevet var frivillig, och du kan använda TheCord utan att ha varit med i den.",
        "Vi fattar inga beslut om dig med automatiska medel som får rättsliga följder för dig eller på liknande sätt påverkar dig betydligt. Vi bygger ingen profil av dig för reklam eller för något eget ändamål. Clerks skydd mot missbruk gör egna kontroller av din webbläsare, som beskrivs under Clerk och delat ansvar och Cookies och lagring i webbläsaren.",
      ],
    },
    {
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
          "**Rapporter:** en rapport om ett meddelande i en server, eller om en medlem i den, läses av den serverns ägare och moderatorer, som ser vem som rapporterade, orsaken, din rad och, om en sådan har kommit in till oss, meddelandet så som författaren signerade det, med nycklarna till eventuella filer som hör till det. En rapport om en servers ägare läses av serverns moderatorer, om den har några, och av den som driver TheCord, som ser det rapporten själv innehåller och inte får någon väg in i servern. En rapport om ett direktmeddelande, eller om en person du bara mött i en konversation, läses bara av den som driver TheCord, eftersom bara de två personerna i en konversation kan läsa den. När en rapport väntar på den som driver TheCord får hen ett mejl som säger det, utan namn och utan något ur rapporten. Den som rapporteras visas inte en rapport om sig som en självklarhet och får inte veta vem som gjorde den. Ingen utom de som läser rapporten får veta ditt namn. En rapport lämnar ut meddelandet du rapporterar, och bara det, till dem som läser den: resten av konversationen förblir oläsbar för oss.",
        ],
        "Vi säljer inte uppgifterna och använder dem inte till reklam.",
        "Vi har ingen nyckel till dina meddelanden. Begär en myndighet med rättslig grund något lämnar vi bara ut det vi har, det som den här policyn listar, och vi kan inte dekryptera det.",
      ],
    },
    {
      title: "Vad krypteringen skyddar, och vad den inte gör",
      blocks: [
        "TheCord är end-to-end-krypterat. Textmeddelanden, svar, redigeringar, reaktioner, raderingar, filer och ljudet i samtal krypteras på din enhet innan de lämnar den, med nycklar från MLS (RFC 9420, i ett bibliotek som körs i din webbläsare). Nycklarna finns på enheterna hos personerna i en konversation. Vi har ingen huvudnyckel, och ingen, Konrad Dahl inte heller, kan läsa ett meddelande, öppna en fil eller avlyssna ett samtal från servern eller dess säkerhetskopior. Ett samtal har samma nycklar som hela servern det hålls i, inte egna för dem som är med i samtalet (se Röst och LiveKit).",
        [
          "**Förlorade enheter, förlorad historik.** Förlorar du alla enheter är din meddelandehistorik borta och vi kan inte få tillbaka den, även om du har kvar återställningsnyckeln. Nyckeln återställer din identitet, så att de du pratar med fortsätter lita på dig; den återställer inte meddelanden. Det bekräftar du när du sätter upp din första enhet.",
          "**Ingen tidigare historik för nya medlemmar.** En person som går med ser bara det som skickas därefter. En enhet du lägger till börjar också tom; för direktmeddelanden kan du be den hämta din historik från en av dina enheter som har den, och bara du kan godkänna det, på den enheten.",
          "**Ingen dold åtkomst.** Ägare, moderatorer och vi har inget extra sätt att läsa. De agerar på det folk rapporterar till dem.",
          "**De gamla läsbara meddelandena är raderade.** Meddelanden och filer som skickades innan krypteringen slogs på sparades så att vi kunde läsa dem. Alla raderades från tjänsten senast den 25 december 2026, och inget nytt sparas på det sättet. Säkerhetskopior från tiden före det innehåller dem fortfarande tills den sista går ut den 8 januari 2027, och disken kan ha kvar spår i sitt lediga utrymme tills det används igen.",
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
          "**Namn och bilder:** ditt namn, namnen på en server och dess kanaler tills ägarens enhet har krypterat dem, serverbeskrivningar, kanalämnen, vilka kanaler som är privata och vem som får läsa dem, profilbilder och serverikoner. De är inte krypterade.",
          "**Din e-postadress:** den ligger krypterad i databasen, så en kopia av databasen visar den inte. Nyckeln finns på servern, som måste kunna skriva till dig och visa adressen för dig själv. Därför kommer vi åt den.",
          "**Närvaro och skrivning:** om du är online, inaktiv eller skriver, medan du är ansluten. Bara i minnet.",
          "**Läsmarkörer:** att en av dina enheter talade om för de andra att du hade läst något, och när. Var det var och hur långt du läste är krypterat.",
          "**Tid och storlek:** att ett krypterat meddelande eller en fil av en viss storlek kom in i en viss grupp vid en viss tid, att dina enheter hämtade det och hur långt var och en av dem har kommit. Anropet kommer från ditt inloggade konto, så servern ser vem som skickar i det ögonblick det sker, även om den inte sparar avsändaren med meddelandet. För en fil sparar den kontot som laddade upp den.",
          "**Samtal:** vem som är i vilket röstrum och när, vem som har stängt av mikrofonen eller ljudet, och hur stora ljudpaketen är och när de skickas. Inte vad som sägs.",
          "**Enheter och nyckelbyten:** hur många enheter du har, när du lägger till eller tar bort en och när din nyckellogg ändras.",
          "**Rapporter:** vad en rapport innehåller, som det beskrivs under Vilka uppgifter vi sparar.",
          "**IP-adresser:** webbserverns logg ser dem, och röstservern gör det för ett samtal.",
          "**Databasloggen:** varje fråga som skickas genom den driftansvariges databaskonton skrivs i en logg, med kontot och programmet som skickade den. Den finns för att den som läser i databasen för hand ska lämna spår efter sig. Ett värde som skrivs för hand i en fråga loggas så som det skrevs. Appen har ett eget konto, och det den gör åt dig när du använder tjänsten skrivs inte där, utom en fråga som databasen svarar på med ett fel, som skrivs utan sina värden. Loggen raderas automatiskt: varje dag tas loggfiler som är äldre än 31 dagar bort.",
        ],
        "En databasdump eller en säkerhetskopia innehåller det här och chiffertext, och ingen meddelandetext, ingen fil och ingen nyckel till någon av dem.",
      ],
    },
    {
      title: "Hur länge vi sparar uppgifterna",
      blocks: [
        "Det du lägger in i tjänsten finns kvar tills det raderas, utan någon fast raderingstid. Undantaget är de krypterade meddelandena på vår server, som vi raderar så som det står nedan:",
        [
          "**Konto:** tills du raderar det under Inställningar.",
          "**Andra steget:** tills du slår av autentiseringsappen eller tar bort nyckeln, eller raderar kontot. En använd reservkod ligger kvar som använd hash tills du gör nya koder eller slår av appen.",
          "**Godkännande av villkoren:** så länge kontot finns.",
          "**Medlemskap:** tills du tas bort ur servern, lämnar den eller raderar kontot.",
          "**Förfrågningar om att gå med:** en godkänd förfrågan raderas när medlemmen läggs till. En väntande eller avslagen förfrågan finns kvar tills servern eller ditt konto raderas.",
          "**Inbjudningslänkar:** tills servern raderas. Raderar du kontot tas länken som visar vem som gjorde en inbjudan bort.",
          "**Inloggningssätt:** tills du raderar kontot.",
          "**Läsmarkörer:** en läsmarkör är ett meddelande i gruppen av dina egna enheter, och dess chiffertext raderas som för vilket meddelande som helst, och senast när kontot raderas.",
          "**Närvaro och skrivning:** sparas inte. De finns medan du är ansluten, och några sekunder efter att du stängt den sista fliken finns inget kvar.",
          "**Meddelanden, svar, redigeringar och reaktioner:** vi raderar chiffertexten för varje sådant från vår server när varje enhet i konversationen har hämtat det och det är minst 30 dagar gammalt; ett jobb gör det en gång om dagen. Detsamma gäller ändringarna som lägger till och tar bort enheter. En enhet som inte har öppnats håller kvar det som skickats sedan den gick med, tills den öppnas eller tas bort. Allt försvinner direkt, hur gammalt det än är, när en konversation raderas (en direktkonversation: när båda kontona är borta), en privat kanal raderas eller en server raderas. En servers publika kanaler delar en grupp, och vi kan inte skilja dem åt i den, så att radera en publik kanal raderar inte chiffertexten för dess meddelanden: den försvinner enligt 30-dagarsregeln. En redigering och en radering är i sig krypterade meddelanden, som servern inte kan skilja från andra, så att radera ett meddelande tar inte bort dess chiffertext direkt; enheterna hos personerna i konversationen slutar visa det. **Filer** sparas skilt från meddelandena: en fils chiffertext tas bort när dess meddelande raderas, när dess konversation, kanal eller server raderas och när kontot som sparade den raderas. En fil som laddades upp men aldrig skickades tas bort vid första uppladdningen som någon gör när den är ett dygn gammal. På en enhet ligger ett meddelande kvar tills det raderas, enheten tas bort eller webbläsarens data rensas. En kopia som någon redan har gjort genom en skärmbild är deras. En kopia som skickats till oss i en rapport sparas så som det beskrivs under Rapporter.",
          "**Direktmeddelanden:** på samma sätt, med konversationen. Raderar du ditt konto ligger de krypterade meddelandena du skickade kvar i den andra personens konversation, läsbara bara på deras enheter, och visas som Raderad användare. En konversation raderas, med all chiffertext vi har av den, när båda personernas konton är borta.",
          "**Enheter och nycklar:** en enhets certifikat och nyckelpaket tills du tar bort enheten eller raderar kontot (ett engångsnyckelpaket lämnas ut en gång och går ut senast 90 dagar efter att det publicerades); din signerade nyckellogg tills du raderar kontot.",
          "**Återställning:** tills du byter återställningsnyckel eller raderar kontot.",
          "**Bilder:** tills du byter eller tar bort dem, och när du raderar kontot (din profilbild) eller servern raderas (dess ikon). När en bild byts tas den gamla filen bort direkt.",
          "**Bannlysningar och tystningar:** en bannlysning finns kvar tills en ägare eller en moderator häver den, servern raderas eller du raderar kontot. En tystning har ingen verkan längre när den upphör, högst en vecka efter att den gavs, och dess post finns kvar tills en ny tystning ersätter den eller servern eller ditt konto raderas.",
          "**Moderationslogg:** så länge servern finns. Raderar du kontot ligger de poster som nämner dig kvar i loggen utan koppling till dig och visas som Raderad användare.",
          "**Avstängning:** uppgiften finns på ditt konto tills vi häver avstängningen eller en ny ersätter den. En avstängning med ett slut har ingen verkan efter det. Raderar du kontot medan det är avstängt sparas koden, numret, datumen och orsaken tills avstängningen är över eller vi häver den, eller i 12 månader om den inte har något slut, och raderas sedan inom ett dygn. Våra poster om avstängningar sparas så länge TheCord finns. Raderar du kontot ligger de kvar utan koppling till dig.",
          "**Blockeringar:** tills du tar tillbaka blockeringen eller någon av er raderar kontot.",
          "**Rapporter:** beviset som följde med en rapport (det signerade meddelandet och nyckelloggen) raderas 90 dagar efter att rapporten gjordes, oavsett om den har hanterats. Själva rapporten, med orsaken, din rad, vem som rapporterades, vem som hanterade den, gruppen och numret på det rapporterade meddelandet och åtagandet, ligger kvar så länge servern finns, och en rapport utanför en server tills den som driver TheCord har hanterat den och tar bort den. Raderar du ditt konto ligger rapporterna du gjorde kvar utan koppling till dig och visas som Raderad användare, och rapporterna om dig ligger kvar utan koppling till dig. En rapport är en del av hur en server och sajten tar hand om sina medlemmar. Ber du oss radera en rapport om dig prövar vi det för sig och ger dig vår anledning om vi behåller den, till exempel att den behövs för att hantera ett pågående ärende eller för att försvara ett rättsligt anspråk.",
          "**Servrar:** tills ägaren raderar dem, eller raderar sitt konto medan ingen annan är medlem.",
          "**Aviseringsinställningar:** tills du ändrar dem, du tas bort ur servern, kanalen raderas eller du raderar kontot.",
          "**Gränsräknare:** en rad tas bort när dess tidsfönster tog slut för mer än ett dygn sedan (städningen körs när någon nästa gång gör något av det vi räknar så här, så en lugn dag kan det dröja längre), och tillsammans med ditt konto. Räknarna för nyhetsbrevsanmälan, som inte hör till något konto och sparas under en hash av en nätverksadress, tas bort enligt samma dygnsregel och i samma städning.",
          "**Anmälan till nyhetsbrevet:** tills meddelandet om att TheCord har öppnat har skickats plus 12 månader, tills du raderar dina uppgifter under Inställningar med samma adress, eller tills du ber oss radera den på [contact@konradsystems.se](mail).",
          "**Säkerhetslogg:** 12 månader, sedan raderas varje händelse; allt tas bort med kontot.",
          "**Serverlogg:** högst 24 timmar.",
          "**Databasloggen:** loggfiler som är äldre än 31 dagar raderas varje dag.",
          "**Säkerhetskopior:** det du raderar är borta ur alla kopior inom 14 dagar. Varje nattlig kopia sparas i 7 dagar, och Hetzners dagliga bild av hela servern, som också innehåller de kopiorna, sparas i 7 dagar.",
        ],
        "Om en myndighet med rättslig grund förelägger oss att bevara något sparar vi det så länge föreläggandet gäller, även längre än tiderna ovan.",
      ],
    },
    {
      title: "Anmälan till nyhetsbrevet",
      blocks: [
        "Medan TheCord var under utveckling var kontoskapandet begränsat, och startsidan erbjöd en anmälan för att få veta när det öppnar. Nu är TheCord öppet, och anmälan tar inte emot några nya adresser. Avsnittet gäller dem som lämnades innan. Ingen behövde ett konto för den, och formuläret sätter ingen kaka och skickar inget e-postmeddelande.",
        [
          "**Vad som sparas:** din e-postadress (med små bokstäver), språket på sidan du använde (svenska eller engelska) och tiden du anmälde dig, samt vilken version av samtyckesraden du kryssade i. Inget annat: inget namn, ingen IP-adress och ingen information om din enhet hamnar där, och den är inte kopplad till något konto.",
          "**Varför:** för att vi ska kunna skriva till dig en gång, när TheCord öppnar, och berätta att det har öppnat. Rättslig grund är ditt samtycke, artikel 6.1 a i GDPR. Du lämnar det genom att kryssa i rutan vid formuläret, och du kan ta tillbaka det när som helst genom att skriva till [contact@konradsystems.se](mail); att du drar tillbaka det påverkar inte det som gjorts före.",
          "**Hur länge:** tills meddelandet om att TheCord har öppnat har skickats plus 12 månader, eller tills du ber oss radera den, vilket som inträffar först. Skriv till [contact@konradsystems.se](mail) så tar vi bort den.",
          "**Vem som tar emot den:** adressen ligger kvar i vår egen databas på servern som beskrivs under Drift och loggar. När TheCord öppnar skriver vi till dig en gång. Brevlådan eller e-posttjänsten som skickar det meddelandet behandlar din adress bara för att skicka det, som vårt personuppgiftsbiträde. Adressen lämnas inte till någon annonsör och inte till någon annan tjänst, Clerk inräknat. Meddelandet säger hur du får din adress raderad.",
        ],
        "För att formuläret inte skulle kunna användas för att översvämma oss räknade vi varje anropares anmälningar under en timme, under en hash av anroparens nätverksadress, gjord med en hemlig nyckel, i tabellen som beskrivs under Gränser, och räkningen tas bort när dess fönster tagit slut för mer än ett dygn sedan. Själva adressen sparas inte där, och vi behandlar hashen som en personuppgift (se Vilka uppgifter vi sparar). Anmäler du dig två gånger med samma adress ändras ingenting och du får samma svar.",
      ],
    },
    {
      title: "Exportera och radera",
      blocks: [
        "Under Inställningar laddar du ned en JSON-fil: din profil (med vilken version av villkoren du godkände och när), dina medlemskap, dina aviseringsinställningar, servrarna du äger, uppgifter om filerna du har laddat upp, rapporterna du gjort (orsaken, din rad, servern, tiden och om den är hanterad; personen eller meddelandet du rapporterade nämns inte), de personer du har blockerat, din säkerhetslogg för de senaste 12 månaderna och moderering som rör dig, och, för varje krypterad direktkonversation, en förteckning över de chiffertexter av den som vi fortfarande har: numret, tiden den sparades, storleken och ett hashvärde, för upp till 5 000 per konversation, de äldsta först. Den kan inte innehålla det servern inte kan läsa. Dina krypterade meddelanden finns på dina enheter, där du kan läsa och kopiera dem; det finns ännu ingen knapp som sparar dem till en fil. En rapport om dig finns inte med i filen som en självklarhet, och inte heller beviset som följer med den, eftersom de innehåller andra människors uppgifter och en rapport kan vara en del av ett pågående ärende. Du kan begära dem enligt artikel 15 genom att skriva till [contact@konradsystems.se](mail). Vi skickar då det de innehåller om dig, med namnet på den som rapporterade och sådant annat som skulle visa vem det var struket, och där vi utelämnar något säger vi vad och varför. Du kan ladda ner filen fem gånger i timmen.",
        "Där kan du också radera dina uppgifter på TheCord och behålla inloggningen, eller radera även den gemensamma inloggningen. Det går till i den här ordningen:",
        [
          "Raderar du även den gemensamma inloggningen sker allt nedan först och vi raderar dig hos Clerk sist. Misslyckas det hos Clerk är dina uppgifter här redan raderade och bara inloggningen finns kvar: logga in igen och radera den en gång till, eller skriv till [contact@konradsystems.se](mail).",
          "Vi raderar ditt konto, dina medlemskap, dina aviseringsinställningar, dina gränsräknare, bannlysningarna och tystningarna du står under, dina enheter, nycklar och din återställningsblob, gruppen som bara dina egna enheter var med i med det vi har av den, och varje fil du laddat upp, från databasen och från serverns disk.",
          "En server du äger raderas med sin ikon när du är den enda medlemmen i den. Har servern andra medlemmar stoppas raderingen, med en lista över de servrarna och en länk till var och ens inställningar: lämna över servern till en annan medlem, eller radera den där, och radera sedan kontot. Din profilbild raderas med kontot.",
          "De krypterade meddelandena du skickade ligger kvar i de konversationer och servrar där de skickades, läsbara bara för personerna där på deras enheter och utan koppling till dig, och visas som Raderad användare. Vår chiffertext av dem raderas så som det står under Hur länge vi sparar uppgifterna. Vi kan inte radera ett enskilt meddelande av dig, eftersom vi inte kan läsa vilket det är, och därefter kan ingen radera dem ett och ett. Vi säger här vad artikel 11 i dataskyddsförordningen tillåter oss att säga: vi kan inte peka ut ett enskilt meddelande som ditt. Vill du att något ska bort, radera det först; chiffertexten för ett raderat meddelande försvinner som för vilket annat som helst.",
          "Posterna i en servers modereringslogg som nämner dig ligger kvar utan koppling till dig, som Raderad användare. De innehåller åtgärden och orsaken och ingen meddelandetext.",
          "Har ditt konto varit avstängt ligger våra poster om det kvar utan koppling till dig. De innehåller vad som gjordes, orsaken, slutet och tidpunkten. Är kontot avstängt när du raderar det fortsätter avstängningen att gälla, och vi sparar koden från ditt Clerk-id, som beskrivs under Vilka uppgifter vi sparar, tills den är över.",
          "Dina blockeringar försvinner med kontot. Rapporterna du gjorde ligger kvar i kön där de gjordes, utan koppling till dig, och deras bevis försvinner 90 dagar efter att varje rapport gjordes.",
          "En konversation där båda personerna är borta raderas med sina meddelanden.",
        ],
        "Samma Clerk-konto används av Volonto, Dial-In och Drone Delights, så raderar du den gemensamma inloggningen loggas du ut från alla. Raderar du bara dina uppgifter på TheCord finns inloggningen kvar och vi avslutar sessionen du är i. Inget av valen tar bort det som de tjänsterna har sparat.",
        "Raderar du kontot i kontomenyn försvinner bara inloggningen. Det som sajterna har sparat finns kvar, så radera det på varje sajt först, eller skriv till [contact@konradsystems.se](mail).",
      ],
    },
    {
      title: "Dina rättigheter",
      blocks: [
        [
          "**Tillgång (artikel 15) och dataportabilitet (artikel 20):** exportera dina uppgifter under Inställningar, eller skriv till oss. Det vi har är det som den här policyn listar. Exporten innehåller inte innehållet i dina krypterade meddelanden: vi har det bara krypterat och kan inte läsa det; du läser och kopierar det på dina enheter. Exporten innehåller inte allt vi har om dig; skriv till oss om resten.",
          "**Rättelse (artikel 16):** namn och e-postadress kopieras från Clerk varje gång du loggar in, så en ändring du gör hos Clerk når oss nästa gång. Skriv till oss om något är fel, så rättar vi det hos oss.",
          "**Radering (artikel 17):** radera kontot under Inställningar, eller enskilda meddelanden i appen. Det som blir kvar efter det står under Exportera och radera. Vi kan inte hitta ett enskilt meddelande på begäran, eftersom vi inte kan läsa vilket det är, och artikel 11 i dataskyddsförordningen låter oss då avslå en begäran om ett visst meddelande. Ger du oss ett sätt att hitta det, till exempel servern och tiden, tittar vi på det. Den som skrev det kan radera det för alla i konversationen, och dess chiffertext försvinner som för vilket annat meddelande som helst. För ett meddelande som blir kvar när skribenten raderat kontot finns det ingen som kan radera det ett och ett.",
          "**Begränsning (artikel 18):** du kan be oss begränsa behandlingen medan vi kontrollerar om dina uppgifter är riktiga, eller om din invändning väger tyngre än vårt intresse, och i de övriga fall som artikeln nämner.",
          "**Invändning (artikel 21):** du kan invända mot all behandling som bygger på berättigat intresse, alltså allt som räknas upp under Att hålla tjänsten säker, Att kunna återställa tjänsten efter ett fel, Att kunna visa att du godkände villkoren, Att hålla ordning i en server, Att hålla ordning i tjänsten och Att ta hand om rapporter i Varför vi behandlar uppgifterna.",
          "**Återkalla samtycke (artikel 7.3):** du kan när som helst ta tillbaka ditt samtycke till nyhetsbrevet genom att skriva till oss.",
        ],
        "Skriv till [contact@konradsystems.se](mail). Det kostar inget. Vi svarar inom en månad. Är din begäran komplicerad eller har vi många, kan vi ta upp till två månader till, och vi berättar då varför inom den första månaden. Vi kan be dig styrka vem du är. Du har också rätt att lämna klagomål till Integritetsskyddsmyndigheten (IMY) på [imy.se](imy), eller till myndigheten i det EU-land där du bor eller arbetar.",
      ],
    },
    {
      title: "Clerk och delat ansvar",
      blocks: [
        "Clerk (USA) sköter inloggningen åt oss som personuppgiftsbiträde, under ett personuppgiftsbiträdesavtal. Ansvaret är delat:",
        [
          "**Clerk har inloggningen:** e-postadress, namn, ditt lösenord om du har valt ett, kopplingen till ditt Google-konto om du loggar in med Google, och dina sessioner. TheCords eget andra steg finns inte hos Clerk.",
          "**Vi har appens uppgifter:** servrar, medlemskap och chiffertext, och kopplingen till din person hos Clerk: Clerks id, som vi sparar med e-postadressen och namnet vi kopierade när ditt konto skapades.",
          "**När du raderar även den gemensamma inloggningen** raderar vi dig hos Clerk. Raderar du bara dina uppgifter på TheCord har Clerk kvar din inloggning. Mer om hur Clerk hanterar uppgifter finns i [Clerks integritetspolicy](clerk).",
        ],
        "När du loggar in med Google får Google veta att du loggar in i vår inloggningstjänst och lämnar ditt namn och din e-postadress till Clerk. Google hanterar det enligt sin egen integritetspolicy.",
        "Clerk laddas på inloggningssidan, på inbjudningssidan och medan du är inloggad, och inte på sidor du bara läser. Själva chatten körs på en adress utan Clerk-skript (se Cookies och lagring i webbläsaren). Din webbläsare kontaktar Clerks värdar `clerk.konradsystems.se`, `cdn.protect.clerk.com` och `*.client.protect.clerk.com` (inloggning och skydd mot missbruk), och medan du är inloggad också `img.clerk.com` (din profilbild). Clerk får därför din IP-adress och tekniska signaler från din webbläsare på de sidorna. Clerk ser att du loggar in, och aldrig ett meddelande. Den rättsliga grunden för skyddet mot missbruk är berättigat intresse, artikel 6.1 f: att hålla inloggningen säker mot automatiska attacker. Du kan invända, se Dina rättigheter.",
        "Clerk finns i USA. Enligt Clerk bygger överföringen på EU–USA-ramverket för dataskydd (Data Privacy Framework), som Clerk är certifierat enligt, och på EU:s standardavtalsklausuler i dess personuppgiftsbiträdesavtal. Om ramverket slutar gälla finns klausulerna kvar. Du kan få en kopia av klausulerna genom att skriva till [contact@konradsystems.se](mail).",
        "Ett Clerk-konto som raderas och skapas på nytt med samma e-postadress är ett nytt konto i TheCord. Det kopplas aldrig till det gamla, och det som de gamla enheterna hade följer inte med.",
      ],
    },
    {
      title: "Säkerhetsmejl och Brevo",
      blocks: [
        "När en ny enhet loggar in på ditt konto, eller ett andra steg, en passkey eller dina reservkoder läggs till, tas bort eller skapas, eller en reservkod används, eller andra steget låses efter felaktiga koder, skickar vi ett mejl om det; det du ställer in i ett svep berättas i ett mejl. Brevo (Sendinblue SAS, Frankrike) skickar det åt oss som personuppgiftsbiträde, med ett personuppgiftsbiträdesavtal. Brevo får din e-postadress och mejlets text, som innehåller vilken sorts ändring det var, webbläsarens namn (till exempel Firefox on Linux) och var din säkerhetslogg finns. Din IP-adress skickas inte till Brevo. Mejlet innehåller inga länkar. Brevo lägger in en liten osynlig bild som berättar för Brevo när mejlet öppnas; vårt abonnemang där kan inte stänga av det, och vi använder det inte till något. Laddar ditt mejlprogram inte bilder berättas ingenting.",
        "Mejlet skickas när ändringen görs (när du ställer in ditt andra steg skickas det en minut senare, så att det du lade till under den minuten står i ett mejl), och misslyckas första försöket provar vi en gång till. Ändringen står i din säkerhetslogg oavsett om mejlet kommer fram. Vi använder Brevo bara för det här mejlet, aldrig för nyheter eller reklam. Den rättsliga grunden är vårt berättigade intresse av att hålla ditt konto säkert, artikel 6.1 f; du kan invända, se Dina rättigheter.",
      ],
    },
    {
      title: "Röst och LiveKit",
      blocks: [
        "Röst går genom LiveKit, en mediaserver som vi kör själva på samma server hos Hetzner som appen, med sin relästation för dem som sitter på mobildata eller bakom en hemmarouter. Det är programvara vi driver, inte ett annat företag som tar emot dina uppgifter. Den ser IP-adressen för alla i ett rum, vilket rum de är i och när, om deras mikrofon är på, vilken av sina enheter de använder, och hur stora ljudpaketen är och när de skickas. Den kan inte höra samtalet. Ljudet krypteras på din enhet och låses upp på de andras enheter, och varken den här servern eller vi har nycklarna. Nycklarna hör till den server som samtalet hålls i. Därför skulle varje medlems enhet i den servern kunna låsa upp ljudet i ett samtal där, om den fick tag i paketen, även när medlemmen inte är med i samtalet. Appen sparar vilket röstrum du är i och om du har stängt av mikrofonen eller ljudet, så länge du är i rummet, en moderators avstängning tills den hävs, och inget av själva ljudet.",
      ],
    },
    {
      title: "Drift och loggar",
      blocks: [
        "Vi kör TheCord på en server i Tyskland (Nürnberg) hos Hetzner Online GmbH, som är personuppgiftsbiträde enligt ett personuppgiftsbiträdesavtal. Konrad Dahl administrerar servern. Servrar, medlemskap och chiffertext ligger i databasen där och skickas inte till någon annan tjänst.",
        "Som webbtjänster brukar göra loggar vår webbserver varje anrop utom anrop till en inbjudningslänk: tid, IP-adressen med sista delen borttagen (en IPv4-adress behåller sina tre första tal, en IPv6-adress sina tre första grupper), vilket värdnamn som efterfrågades, metod, sidans adress utan frågedel, svarskod, storlek och svarstid. Inga rubriker, cookies eller innehåll loggas. Loggen används för att upptäcka och utreda missbruk och attacker, och den raderas efter högst 24 timmar.",
        "Domänens namnposter, som talar om för en enhet vilken adress tjänsten har, finns hos Cloudflare, Inc. (USA), som är vårt personuppgiftsbiträde för det enligt ett personuppgiftsbiträdesavtal. Anrop från din enhet till TheCord själv går inte via Cloudflare: de går direkt till vår server i Tyskland, så inga meddelanden passerar den. Undantaget är inloggningen: den inloggningsadress som din enhet kontaktar (clerk.konradsystems.se) drivs av Clerk bakom Cloudflares nätverk, så Cloudflare för den trafiken vidare som en del av Clerks tjänst. Cloudflares namnservrar ser namnet som efterfrågades och adressen till den DNS-resolver som frågade, och en resolver kan skicka vidare en förkortad form av din egen adress. Enligt Cloudflare bygger överföringen till USA på EU–USA-ramverket för dataskydd (Data Privacy Framework), som Cloudflare är certifierat enligt, och på EU:s standardavtalsklausuler. Du kan få en kopia av klausulerna genom att skriva till [contact@konradsystems.se](mail).",
        "Mejl du skickar till [contact@konradsystems.se](mail) tas emot av Cloudflares e-postdirigering (USA) och levereras till en brevlåda hos Google (USA), som Google driver enligt sin egen integritetspolicy. Google och Cloudflare är certifierade enligt EU–USA-ramverket för dataskydd (Data Privacy Framework).",
        "Servern säkerhetskopieras: databasen varje natt och hela servern varje dag hos Hetzner. Hur länge loggen och kopiorna sparas står under Hur länge vi sparar uppgifterna.",
      ],
    },
    {
      title: "Cookies och lagring i webbläsaren",
      blocks: [
        "TheCord sparar något i din webbläsare för att inloggningen, kontots säkerhet och dina inställningar ska fungera. Vi använder inget för statistik, analys eller reklam.",
        "**När du bara läser en sida** (startsidan, villkoren, den här policyn och de andra öppna sidorna) sätter TheCord ingen cookie, sparar ingenting i din webbläsare och laddar inget skript från Clerk.",
        "**När du öppnar inloggningssidan eller en inbjudningslänk, och medan du är inloggad,** körs Clerks skript och detta sparas eller laddas:",
        [
          "`__client_uat` och `__client_uat_` följt av en kort kod (Clerk) talar om för sidan om du är inloggad. Clerk sätter dem för hela konradsystems.se, så de når också de andra tjänsterna som Konrad Dahl driver under det namnet.",
          "**Clerks skydd mot missbruk** sparar ett id och visst tillstånd i webbläsarens lokala lagring (`__clerk_protect_pid`, `__clerk_protect_st:clerk.konradsystems.se` och `__clerk_environment`) och kontrollerar din webbläsare och anslutning: din webbläsare kontaktar ett värdnamn som skapats för den under client.protect.clerk.com, på flera portar. Vad Clerk samlar in i de här kontrollerna avgör Clerk, och [Clerks integritetspolicy](clerk) beskriver hur Clerk behandlar uppgifter.",
        ],
        "**Medan du är inloggad** sparas dessutom detta:",
        [
          "`__session` (Clerk) är din session medan du är inloggad.",
          "__cf_bm och _cfuvid (Cloudflare, som en del av Clerks tjänst, på clerk.konradsystems.se) skiljer människor från automatisk trafik; __cf_bm gäller i 30 minuter, _cfuvid tills du stänger webbläsaren.",
          "`tc_browser` (TheCord) är ett slumpmässigt tal som vi sätter i din webbläsare när du är inloggad. Det gör att vi kan skilja en inloggning från en webbläsare där ditt konto använts förut från en där det inte gjort det, för din säkerhetslogg och mejlet om en ny enhet. En hash av det sparas i din säkerhetslogg. Den delas av huvudsajten och chattadressen, gäller i 400 dagar, kan inte läsas av skript och skickas ingen annanstans.",
          "`thecord_2fa` är beviset för att den här inloggningen har visat ditt andra steg. Den sätts först när du har skrivit en kod eller använt en passkey, den är signerad, webbläsarens skript kan inte läsa den, den hör till just den här inloggningssessionen och går ut tolv timmar efter att du senast använde TheCord.",
          "På chattens egen adress, chat.thecord.konradsystems.se, och bara när du öppnar chatten, sätter TheCord två cookies. `thecord_enter` (TheCord) är ett slumpmässigt tal som gäller i en timme och ser till att inloggningen som lämnas över till chattadressen lämnas till den här webbläsaren och ingen annan; den tas bort när den har använts. `thecord_chat` (TheCord) är din inloggning på chattadressen, som inte laddar något från Clerk och inte kan läsa Clerks cookies: den är signerad, skript kan inte läsa den, den anger dig och den Clerk-session du loggade in med, den slutar gälla så fort sessionen tar slut och den går ut efter sju dagar som mest. När den ges sätter chattadressen också sin egen kopia av bevis-cookien ovan, gjord av beviset för ditt andra steg som du visade på huvudadressen (samma person, samma session och tidpunkten då du visade det), så att du bara tillfrågas om steget en gång och inte igen på chattadressen. Webbläsaren håller de två adressernas cookies isär, så den på huvudadressen når aldrig chattadressen.",
        ],
        "**När du väljer ett ljust eller ett mörkt TheCord** under Inställningar minns `theme` (TheCord) det i den här webbläsaren. Den innehåller ordet light eller dark, gäller i 400 dagar, når huvudsajten och chattadressen och tas bort när du väljer att följa enheten igen. Vi använder den för att rita sidan i rätt färger och sparar inget om den på ditt konto.",
        "**Det vi själva sparar i din webbläsare, förutom cookies:** `drafts` är texten du har börjat skriva i en kanal eller en konversation (högst 50), så att den ligger kvar i rutan när du kommer tillbaka eller laddar om. Den sparas för varje konto för sig, stannar i din webbläsare, skickas ingenstans och tas bort när du skickar meddelandet, tömmer rutan eller loggar ut. `sound-settings` är mikrofonen du har valt för samtal och hur dess ljud behandlas; det stannar i din webbläsare, skickas ingenstans och tas bort när du går tillbaka till standardvalen. När du loggar in från en inbjudningslänk sparas länken i `invite-link` i den fliken tills du är tillbaka, så att inloggningstjänsten inte får den, och tas sedan bort. Dina aviseringsinställningar, vilka kanaler och servrar du har tystat, sparas på ditt konto.",
        "Chatten körs på en egen adress, chat.thecord.konradsystems.se, och sparar sitt tillstånd i webbläsarens IndexedDB på den adressen (`thecord-e2ee`): din enhets nycklar och de konversationer den kan läsa, förseglade med AES-256-GCM under en nyckel som webbläsaren håller och inte kan be att lämna ut. Chattsidan laddar inget skript från någon annan. En service worker på den adressen håller kvar den version du har fått, i två cacheminnen i webbläsaren: `thecord-build-pin` har den signerade listan med hashvärdet för varje fil i versionen, dess signatur och nyckeln som kontrollerar den, samt en nyare signerad lista medan den väntar på att du ska godkänna den, och `thecord-build-files` har de filer i versionen som klarade kontrollen, så att en ändrad fil upptäcks innan den körs. Allt det stannar i din webbläsare och skickas ingenstans; det försvinner när du tar bort enheten under Inställningar, rensar webbplatsens data eller raderar webbläsarens profil.",
      ],
    },
    {
      title: "Ändringar",
      blocks: [
        "Vi uppdaterar den här policyn när tjänsten eller behandlingen ändras. Den senaste versionen finns alltid på den här sidan, och datumet överst anger från när den gäller. När villkoren ändras på ett betydande sätt ber TheCord dig läsa dem på nytt och godkänna dem innan du går vidare.",
        "29 december 2026: vi har rättat policyn så att den stämmer med vad appen gör. Förlorar du alla enheter är din meddelandehistorik borta, även om du har kvar återställningsnyckeln. Dataexporten innehåller inte dina krypterade meddelanden, och det finns ännu ingen knapp som sparar dem till en fil. Appen kan ännu inte skicka oss en signerad kopia av ett krypterat meddelande. Vi har också lagt till uppgifter som saknades om aviseringar till en stängd webbläsare, cookies, filer, gamla direktmeddelanden, mejl till oss och begäranden från myndigheter.",
        "30 december 2026: samtal är nu end-to-end-krypterade, och det står i policyn. Där står också vad servern fortfarande ser av ett samtal, och att alla medlemmar i en server har nycklarna till samtalen där.",
        "31 december 2026: meddelandena och filerna som sparades läsbart före krypteringen är raderade, och appen kan inte längre spara några sådana. Policyn säger nu när den sista säkerhetskopian av dem går ut, och dataexporten och rapporterna nämner dem inte längre. När du loggar in från en inbjudningslänk väntar länken i din egen flik, och Clerk får den inte längre. Policyn säger nu också att namnen på servrar och kanaler krypteras; tidigare stod det att de aldrig gjorde det. En rapport om en servers ägare når nu också den som driver TheCord. Vi räknar nu hur mycket krypterad data varje person sparar på ett dygn. TheCord är öppet för alla, så anmälan till nyhetsbrevet tar inte emot några nya adresser, och policyn säger vad som händer med dem vi har. Vi kan nu stänga av ett konto, och policyn säger vad vi sparar när vi gör det, och vad som blir kvar om du raderar kontot under tiden.",
        "1 januari 2027: policyn säger nu att Clerk har ditt lösenord om du loggar in med e-postadress och lösenord. Tidigare stod det bara att vi inte sparar något.",
        "1 januari 2027: policyn säger nu att din enhet talar om för servern vem du nämner eller svarar i en kanal. Så har det fungerat sedan aviseringarna till en stängd webbläsare kom, men det stod inte här.",
        "1 januari 2027: du kan välja ett ljust eller ett mörkt TheCord, och en cookie minns det i din webbläsare. Reglaget Visa blockerade åtgärder är borta, och det som det sparade i webbläsaren också.",
      ],
    },
  ],
};

export const terms: LegalDoc = {
  title: "Användarvillkor",
  description: "Villkoren för att använda TheCord: ditt konto och dina nycklar, innehåll och uppförande, vad vi kan och inte kan göra eftersom allt är krypterat, och vad vi ansvarar för.",
  applies: APPLIES,
  sections: [
    {
      title: "Vem som tillhandahåller tjänsten",
      blocks: [
        "TheCord är en liten social plattform med slutna chattservrar. Den drivs av Konrad Dahl som privatperson, och i de här villkoren betyder ”vi” honom. Tjänsten är gratis. Du når oss på [contact@konradsystems.se](mail), på svenska eller engelska.",
      ],
    },
    {
      title: "Konto och inloggning",
      blocks: [
        "För att använda TheCord loggar du in via Clerk, med ett Google-konto eller med e-postadress och lösenord. Ditt konto i TheCord skapas vid det första du sparar, när du börjar lägga upp ditt andra steg. Kontot är personligt, och du ansvarar för att uppgifterna är dina egna och för din inloggning. Du måste ha fyllt 13 år för att använda TheCord. Är du under 18 år måste din vårdnadshavare ha godkänt de här villkoren innan du godkänner dem.",
        "När Clerk har loggat in dig ber TheCord om sitt eget andra steg, en autentiseringsapp eller en passkey, innan appen öppnas. Det skyddar ditt konto i TheCord och bara där, och du ansvarar för att hålla det, och dina reservkoder, för dig själv.",
        "TheCord är end-to-end-krypterat: dina enheter har nycklarna till dina konversationer, och vi har inga. Du ansvarar för dina enheter och för din återställningsnyckel. Förlorar du alla enheter går din historik förlorad och vi kan inte återställa den, även om du har återställningsnyckeln.",
        "Du godkänner de här villkoren på skärmen som kommer efter din första inloggning: du kryssar i rutan för villkoren, bekräftar din ålder och trycker på Godkänn och fortsätt. Vi frågar dig igen när villkoren ändras på ett sätt som spelar roll. Hur vi behandlar personuppgifter beskrivs i [integritetspolicyn](privacy).",
      ],
    },
    {
      title: "Uppförande och moderering",
      blocks: [
        "Du får inte lägga ut olagligt innehåll, hota eller trakassera andra, skicka skräppost eller försöka ta dig in i konton, servrar eller system som inte är dina. [Riktlinjerna för gemenskapen](guidelines) är en del av de här villkoren och säger mer om vad som inte är tillåtet.",
        "Servrarna modereras av sina ägare och moderatorer. De kan ta bort, bannlysa och tysta medlemmar efter sin roll, godkänna vem som går med, och ägaren kan radera servern. De kan inte läsa det som inte är deras: en konversation går bara att läsa för personerna i den. De agerar på det folk rapporterar till dem och på det de själva ser som medlemmar. Den som bryter mot villkoren kan tas bort eller bannlysas från en server, och vi kan stänga av eller radera konton som missbrukar tjänsten.",
        "Eftersom vi inte kan läsa konversationerna agerar vi på det som rapporteras eller anmäls till oss och på det vi kan se, såsom namn och bilder. Vi kan ta bort en person ur en server, stänga av eller radera ett konto och radera en server. Vi kan inte ta bort ett enskilt meddelande från enheterna hos dem som har det. Vi kan ta bort personen, kontot eller servern som meddelandet hör till, vilket hindrar att det skickas vidare till någon annan. Vi kan inte nå en kopia som redan finns på någons enhet.",
      ],
    },
    {
      title: "Innehåll vi kan ta bort, och hur vi beslutar",
      blocks: [
        "Begränsningarna gäller allt du lägger ut på TheCord: meddelanden, filer, bilder, namn och beskrivningar. [Riktlinjerna för gemenskapen](guidelines) anger vad som inte är tillåtet: olagligt innehåll, hot och trakasserier, hat, sexuellt innehåll som rör barn, skräppost och bedrägerier, doxxning, att utge sig för någon annan och angrepp på konton och servrar.",
        "**Vem som beslutar.** I en server beslutar dess ägare och moderatorer, enligt sina roller, och den som driver TheCord beslutar för hela tjänsten. Meddelanden, filer och samtal är end-to-end-krypterade, och vi kan varken läsa eller höra dem. Vi kan se personers namn, beskrivningar, ämnen, bilder och vem som är medlem i vad, och namnet på en server eller kanal bara tills ägarens enhet har krypterat det. Eftersom vi inte kan läsa konversationerna agerar vi på det som rapporteras eller anmäls till oss och på det vi kan se, såsom namn och bilder.",
        "**Vad vi kan göra.** Ta bort innehåll, ta bort en medlem ur en server, bannlysa eller tysta en medlem, stänga av eller radera ett konto och radera en server. Vi agerar noggrant och i proportion till överträdelsen. En allvarlig överträdelse, som sexuellt innehåll som rör barn eller hot om våld, kan leda till att kontot raderas direkt, utan förvarning. Vi kan inte ta bort ett enskilt meddelande från enheterna hos dem som har det. Vi kan ta bort personen, kontot eller servern som meddelandet hör till, vilket hindrar att det skickas vidare till någon annan. Vi kan inte nå en kopia som redan finns på någons enhet.",
        "**Om du inte håller med.** Skriv till [contact@konradsystems.se](mail), säg vilket beslut det gäller och varför du anser att det är fel. Vi tittar på saken igen, med det du lägger till, och vi siktar på att svara skriftligt inom rimlig tid. När saken gäller dina personuppgifter kan du också klaga hos Integritetsskyddsmyndigheten (IMY).",
      ],
    },
    {
      title: "Ditt innehåll",
      blocks: [
        "Det du skriver är ditt. Eftersom det krypteras på din enhet kan vi inte läsa det, och du ger oss ingen rätt att göra det. Du ger oss den rätt vi behöver för att spara det som chiffertext och lämna det vidare till medlemmarna i den konversation där du skrev det, så att de kan läsa det på sina enheter. Du ansvarar för att du får lägga ut det du skriver. Rätten gäller så länge chiffertexten finns. Raderar du ett meddelande upphör den för det meddelandet. Raderar du ditt konto ligger dina meddelanden kvar utan koppling till dig, och rätten gäller för dem tills konversationen eller servern raderas.",
        "När du rapporterar låter du oss läsa det du skriver i rapporten och spara det med den, som [integritetspolicyn](privacy) beskriver. När någon rapporterar dig kan det de berättar eller citerar för oss innehålla det du har skrivit, och vi läser det för rapporten.",
      ],
    },
    {
      title: "Borttagning och avslut",
      blocks: [
        "Du kan sluta använda TheCord när som helst genom att radera ditt konto under Inställningar. Vad som då händer med dina uppgifter beskrivs i [integritetspolicyn](privacy). Ägare och moderatorer kan ta bort medlemmar ur sina servrar och bannlysa eller tysta medlemmar, och vi kan radera servrar och konton som bryter mot de här villkoren. Håller du inte med om ett beslut, se Innehåll vi kan ta bort, och hur vi beslutar.",
      ],
    },
    {
      title: "Tjänsten i befintligt skick",
      blocks: [
        "TheCord är ett personligt projekt och tillhandahålls i befintligt skick, utan garantier för att tjänsten alltid är tillgänglig, felfri eller lämpar sig för ett visst ändamål. Vi kan ändra eller avsluta den, och uppgifter kan gå förlorade. Förlorar du alla enheter går din historik förlorad och vi kan inte återställa den, även om du har återställningsnyckeln. Spara en egen kopia av det som är viktigt för dig; det går ännu inte att exportera krypterade meddelanden till en fil.",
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
        "Vi kan ändra villkoren när tjänsten, lagen eller vår praxis ändras. När en ändring är väsentlig berättar TheCord det för dig på skärmen som kommer innan du fortsätter, och du godkänner de nya villkoren för att fortsätta använda tjänsten. Godkänner du inte kan du exportera dina uppgifter och radera ditt konto från samma skärm. Den senaste versionen finns alltid på den här sidan, och datumet överst anger från när den gäller.",
        "29 december 2026: vi har rättat villkoren så att de stämmer med vad appen gör. Förlorar du alla enheter går din historik förlorad, även om du har återställningsnyckeln. Det går ännu inte att exportera krypterade meddelanden till en fil, och en rapport innehåller ännu ingen signerad kopia av meddelandet. Riktlinjerna, som är en del av villkoren, säger nu hur vi agerar på en rapport utan en sådan.",
        "30 december 2026: villkoren säger nu att samtal är end-to-end-krypterade, precis som meddelanden och filer. Inget av det du har godkänt har ändrats, så ingen behöver godkänna villkoren igen.",
        "1 januari 2027: villkoren säger nu att du också kan logga in med e-postadress och lösenord. Inget av det du har godkänt har ändrats, så ingen behöver godkänna villkoren igen.",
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

export const guidelines: LegalDoc = {
  title: "Riktlinjer för gemenskapen",
  description: "Vad som inte är tillåtet på TheCord, vad serverns ägare och moderatorer gör och vad som händer när reglerna bryts, i en tjänst där vi inte kan läsa konversationerna.",
  applies: APPLIES,
  sections: [
    {
      title: "Om riktlinjerna",
      blocks: [
        "TheCord består av slutna chattservrar där människor pratar med varandra. Riktlinjerna säger vad vi förväntar oss av alla som använder tjänsten. De är en del av [användarvillkoren](terms), och villkoren säger vad som händer när de bryts.",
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
          "**Sexuellt innehåll som rör barn:** allt sådant innehåll, i vilken form det än är. Vi kan inte se in i en krypterad konversation för att ta bort det, så vi agerar på rapporter och anmälningar. Vi väger dem tillsammans med annat vi vet, och kommer vi fram till att innehållet finns där tar vi bort kontot och servern det hör till och kan polisanmäla det.",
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
        "Servrarna modereras av sina ägare och moderatorer, som [villkoren](terms) säger. En ägare kan ta bort, bannlysa och tysta medlemmar, godkänna vem som går med och radera servern. En moderator kan ta bort, bannlysa och tysta gäster och godkänna vem som går med. De läser bara det de är medlemmar i, som alla andra: ingen roll har ett sätt att läsa det som inte är deras. Vi förväntar oss att de:",
        [
          "agerar mot innehåll som bryter mot riktlinjerna genom att ta bort den som lade ut det ur servern, och anmäler det till oss när det är olagligt",
          "tillämpar reglerna lika för alla medlemmar och aldrig använder verktygen för att trakassera någon",
          "anger en sann orsak när de bannlyser eller tystar någon, som personen läser; varje orsak sparas i serverns modereringslogg",
          "ger moderatorrollen bara till personer de litar på och delar inbjudningslänken bara med dem de vill ha i servern",
          "lämnar vidare till oss det de inte kan eller bör hantera själva: olagligt innehåll, hot om våld och allt som rör barn, som det beskrivs under [Rapportera ett problem](report)",
        ],
        "En ägare ansvarar för sin server. Om överträdelser får stå kvar i en server kan vi radera servern, som villkoren tillåter.",
      ],
    },
    {
      title: "Vad som händer när reglerna bryts",
      blocks: [
        "Ägare och moderatorer kan ta bort, bannlysa eller tysta personen i sin server. Vi kan stänga av eller radera kontot för den som missbrukar tjänsten, och radera servrar som bryter mot villkoren. Varken de eller vi kan radera ett enskilt meddelande från enheterna hos dem som har det.",
        "Hur hårt vi agerar beror på hur allvarlig överträdelsen är. Allvarliga överträdelser, som sexuellt innehåll som rör barn, hot om våld eller försök att ta sig in på andras konton, kan leda till att kontot raderas direkt och till en polisanmälan. Vi lovar ingen varning i förväg.",
        "Tycker du att ett beslut från oss är fel kan du säga emot: skriv till [contact@konradsystems.se](mail), som Innehåll vi kan ta bort, och hur vi beslutar i [villkoren](terms) beskriver, så tittar vi på det igen.",
      ],
    },
    {
      title: "Ser du något som bryter mot reglerna",
      blocks: [
        "Rapportera det från appen: tryck på de tre prickarna vid medlemmen, i medlemslistan eller i fältet överst i konversationen, välj en orsak och skriv i din rad vad som hänt. Du kan också skriva till [contact@konradsystems.se](mail) och citera meddelandet. Appen kan ännu inte skicka oss en signerad kopia av ett krypterat meddelande. Läs vad en rapport skickar, och hur länge vi sparar den, på sidan [Rapportera ett problem](report). Innehåll som du tycker är olagligt kan du också anmäla på [Anmäl innehåll](notice).",
      ],
    },
  ],
};

export const report: LegalDoc = {
  title: "Rapportera ett problem",
  description: "Så rapporterar du missbruk, olagligt innehåll eller ett säkerhetsproblem på TheCord, vad en rapport skickar till oss, hur länge vi sparar den och vad vi gör med den.",
  applies: APPLIES,
  sections: [
    {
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
    {
      title: "Rapportera i TheCord",
      blocks: [
        "Du kan rapportera en person utan att lämna appen. Tryck på de tre prickarna vid en medlem i medlemslistan eller i fältet överst i en konversation. Ett enskilt krypterat meddelande går inte att rapportera i appen: rapportera den som skrev det och berätta på din rad vad som stod, var och när.",
        [
          "**Vad den skickar.** En rapport om en person skickar oss vem du rapporterar, servern om du rapporterar från en, din orsak och din rad. Den tar inget ur konversationen på egen hand.",
          "**Vem som läser den.** En rapport om ett meddelande eller en medlem i en server går till den serverns ägare och moderatorer, på en egen sida. De ser vem som rapporterade, orsaken och din rad. En rapport om en servers ägare går till serverns moderatorer, om den har några, och till den som driver TheCord. En rapport om ett direktmeddelande, eller om en person du bara mött i en konversation, går till den som driver TheCord och till ingen annan.",
          "**Den du rapporterar** får inte se din rapport och får inte veta vem som gjorde den. Om en ägare eller en moderator bannlyser eller tystar personen läser personen orsaken. En rapport om en moderator eller en ägare visas inte för den personen.",
        ],
        "Att skriva till oss är fortfarande vägen när innehållet är olagligt, när det handlar om hot eller barn, när moderatorerna inte agerar eller när ägaren är problemet.",
      ],
    },
    {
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
        "Du kan också stoppa meddelandena själv. Blockera personen från ett meddelande, från medlemslistan eller med de tre prickarna överst i en konversation: ingen av er kan då öppna en konversation med den andra eller skicka ett meddelande i en, du kan fortfarande läsa det som skickats, och personens meddelanden i servrar döljs för dig bakom en ruta som du kan öppna. Personen får inget besked. Du tar tillbaka blockeringen under Inställningar.",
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
        "Vi läser varje rapport, tittar på personen och servern den pekar på och på den text ur ett meddelande som den kan innehålla, och beslutar vad som ska göras enligt [villkoren](terms) och [riktlinjerna](guidelines): ta bort en medlem ur en server, stänga av eller radera ett konto eller radera en server. Vi kan skriva tillbaka och be om fler uppgifter. Vi kan inte radera det enskilda meddelandet från de enheter som har det.",
        "TheCord drivs av en person, så vi kan inte lova hur snabbt vi svarar.",
      ],
    },
    {
      title: "Hur länge vi sparar en rapport",
      blocks: [
        [
          "**Själva rapporten** (vem som rapporterade, vem som rapporterades, orsaken, din rad, tiden och vem som hanterade den) sparas så länge servern finns; en rapport utanför en server tills den som driver TheCord har hanterat den och tar bort den.",
        ],
        "Där lagen kräver att vi sparar eller lämnar ut något längre gör vi det lagen kräver. Frågor om en rapport går till [contact@konradsystems.se](mail).",
      ],
    },
    {
      title: "Ditt namn stannar hos oss",
      blocks: [
        "Vi berättar inte för den som rapporteras vem som har rapporterat. En servers ägare och moderatorer, och den som driver TheCord, ser vem som gjorde rapporten de läser, och ingen annan gör det. Undantagen är uppgifter som vi enligt lag måste lämna till en myndighet eller en domstol, och det den som rapporterats har rätt till enligt artikel 15 i dataskyddsförordningen när den som rapporterade inte har ett starkare intresse av att vara anonym. Det väger vi för varje begäran, och vi berättar för den som rapporterats om vi håller något tillbaka.",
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

export const notice: LegalDoc = {
  title: "Anmäl innehåll",
  description: "Så berättar du för oss om olagligt innehåll på TheCord, vad en anmälan bör innehålla, vad vi kan och inte kan göra i en krypterad tjänst och hur du säger emot.",
  applies: APPLIES,
  sections: [
    {
      title: "Vem du berättar för",
      blocks: [
        "Skriv till [contact@konradsystems.se](mail). Det är den enda adressen för anmälningar om olagligt innehåll, för dig som använder TheCord och för myndigheter. Konrad Dahl driver tjänsten som privatperson och läser den själv, på svenska eller engelska.",
        "Vid en vanlig regelöverträdelse i en server kan ägaren eller moderatorerna ofta agera snabbast, och du kan rapportera en person i appen, som [Rapportera ett problem](report) beskriver. Den här sidan är till för innehåll som du tycker är olagligt.",
      ],
    },
    {
      title: "Vad en anmälan bör innehålla",
      blocks: [
        [
          "**Var det finns:** länken till meddelandet (tryck på Kopiera länk till meddelandet på det), eller, för en person, en bild eller ett namn, serverns namn och personens visningsnamn, och länken till servern om du har den. En rapport som görs i appen innehåller det åt dig.",
          "**Varför det är olagligt:** din egen förklaring av vilket innehåll du menar och varför du tycker att det bryter mot lagen.",
          "**Vem du är:** ditt namn och en e-postadress som vi kan svara till. Du behöver inte ange ditt namn när anmälan gäller ett brott som rör sexuella övergrepp mot barn.",
          "**Att du menar det:** en rad som säger att du i god tro anser att det du skrivit är riktigt och fullständigt.",
        ],
        "En anmälan utan allt det här läses ändå. Vi kan skriva tillbaka och be om det som saknas.",
      ],
    },
    {
      title: "Vad vi gör",
      blocks: [
        "Vi siktar på att bekräfta att vi har tagit emot anmälan. Sedan tittar vi på innehållet och beslutar, noggrant, enligt [villkoren](terms) och svensk lag. Beslutet blir ett av dessa: ta bort innehållet, ta bort en medlem ur en server, stänga av eller radera ett konto, radera en server eller inte göra något.",
        "Vi siktar på att berätta vad vi beslutade och varför. När vi tar bort innehåll eller ett konto siktar vi på att berätta för den det gäller vad vi tog bort och varför, utom när lagen eller en myndighet förbjuder det eller när det skulle utsätta någon för fara.",
        "TheCord drivs av en person, så vi kan inte lova hur snabbt vi svarar. Innehåll som rör barn, eller hot mot någons liv, går först.",
      ],
    },
    {
      title: "Vad vi kan se",
      blocks: [
        "Meddelanden, filer och samtal är end-to-end-krypterade, och vi kan varken läsa eller höra dem. Vi kan se personers namn, beskrivningar, ämnen, bilder och vem som är medlem i vad, och namnet på en server eller kanal bara tills ägarens enhet har krypterat det. Vi kan inte läsa konversationerna, så vi kan inte kontrollera en beskrivning eller skärmbild mot själva meddelandet. Skicka den ändå: skriv vem, var och när. Vi väger den tillsammans med annat vi vet.",
        CHILD_ABUSE_WARNING,
        "Det vi då kan göra är att ta bort en person ur en server, stänga av eller radera ett konto eller radera en server. Vi kan inte radera det enskilda meddelandet från de enheter som har det. Vi kan ta bort personen, kontot eller servern som meddelandet hör till, vilket hindrar att det skickas vidare till någon annan. Vi kan inte nå en kopia som redan finns på någons enhet.",
      ],
    },
    {
      title: "Om du inte håller med",
      blocks: [
        "Om vi beslutar mot dig kan du svara med mer information så tittar vi på det igen; skriv till samma adress. Du har också rätt att klaga hos Integritetsskyddsmyndigheten (IMY) på [imy.se](imy) när saken gäller dina personuppgifter.",
      ],
    },
    {
      title: "Anmälningar som inte stämmer",
      blocks: [
        "En anmälan som uppenbart är obefogad, eller som skickas gång på gång för att trakassera någon, kan lämnas obesvarad, och vi kan agera mot kontot som skickar den.",
      ],
    },
    {
      title: "Myndigheter",
      blocks: [
        "En myndighet som har lagstöd kan be oss om uppgifter eller åtgärder på samma adress. Vi svarar på det lagen kräver och inte mer.",
      ],
    },
    {
      title: "Om någon är i fara",
      blocks: [
        "Om någon är i omedelbar fara eller ett brott pågår, ring polisen först: **112** i Sverige. TheCord är ingen larmtjänst.",
      ],
    },
  ],
};
