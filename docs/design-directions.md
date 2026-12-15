# Three directions for TheCord's look

TheCord can be drawn in three clearly different ways, picked by a cookie. Each is a whole system (type, colour, density and surfaces), written as custom properties on `<html>` plus the few shape rules a look needs, and each is applied to every screen, so the server chat, the server list and the server settings can be compared side by side. With no cookie the app looks exactly as it does today.

## The three, in two lines each

**A: Ledger.** A warm paper page with ink and one navy, a serif that speaks and a sans that works, hairline rules in place of boxes, square corners and no shadows. The chat is a letters page, one reading column with a rule under every message, and the server list reads as a ledger.
*It would make TheCord look like a private bank, a law firm's client portal or a long-established paper: a company that wants to be trusted with something that matters, and is happy to be a little slow and formal about it.*

**B: Console.** A cool near-black with one signal green, Inter for the words and the mono for every time and label, thin panes in place of cards, small corners and tight rows. The chat is a log (time, name and text on one line) and the server list is a table.
*It would make TheCord look like a developer-tools or infrastructure company, the kind whose product is open all day: dense, fast, quiet, and serious about the work.*

**C: Commons.** A pale indigo page with white cards floating on it, one violet, Figtree set large, round corners and soft shadows. Every panel is a card, every message a bubble, and the servers are a grid of cards.
*It would make TheCord look like a friendly consumer or community company: a place a team or a club comes back to because it feels welcoming, roomy and easy.*

## How they differ

| | A: Ledger | B: Console | C: Commons |
| --- | --- | --- | --- |
| Type | Source Serif 4 for headings, messages and descriptions; Source Sans 3 for the interface; times and labels in the sans | Inter for the interface; JetBrains Mono for times, counts, labels and the channel names | Figtree throughout, large and heavy in the headings |
| Colour | Paper `#f8f5ee`, ink `#1b2236`, navy accent | Near-black `#0e1013`, text `#e7eaf0`, green accent | Indigo-white `#eef0fb`, white cards, violet accent |
| Light or dark | Light | Dark | Light |
| Density | Spacious: 17 px text, 1.6 line height, wide gaps | Dense: 14 px text on a wide screen, 1.45 line height, rows a few pixels apart | Roomy: 17 px text, big padding on every card |
| Surfaces | Rules and a double-ruled masthead, no shadows, 2 to 4 px corners | 1 px panes, no shadows, 2 to 8 px corners | White cards and bubbles, soft shadows, 8 to 28 px corners |
| Chat | One 44 rem reading column, a rule under each message, messages in the serif | A log: one line per message, a square avatar, your own lines marked by a green edge | Bubbles in one column, yours tinted violet |
| Server list | A ledger: large serif names, a rule between servers | A compact table, one row per server | A grid of cards with the latest message in a pill |
| Server settings | A heading in the left margin and the form beside it, hairlines between | Panes with a mono label | A card per section |

Nothing about what the app does changes between the looks. Every button, form, panel and shortcut is the same, and a message is in the same column whoever wrote it. At 768 px and under (the 390 px phone) the channels are the same slide-in drawer in every look, and the chat runs the full height of the screen under its bar; the looks only colour and shape what is inside them.

## Trying them

The look is the `look` cookie. Set it from the browser's console on any page of the app, then reload:

```js
document.cookie = "look=a; path=/; max-age=31536000"; // or b, or c
```

and remove it to get today's look back:

```js
document.cookie = "look=; path=/; max-age=0";
```

Any other value is ignored and gives today's look. The cookie sets `data-look="a"`, `"b"` or `"c"` on `<html>`, loads only that look's typefaces, and colours the browser's address bar to match the page. It stores a choice of appearance and nothing about the person.

## Where it lives

- `src/site/look.ts`: the three looks, the cookie's name and what counts as a valid value.
- `src/site/look-cookie.ts`: reads the cookie on the server.
- `src/site/look-fonts.ts`: the faces of the three looks, which are not preloaded and are attached to `<html>` only for the look that is on (their files are in `src/fonts`, see its README).
- `src/site/AppShell.tsx` and the two root layouts: put `data-look` on `<html>` and set the browser bar's colour.
- `src/styles/theme.scss`, section 17: every rule of the three looks. Each sits under `html[data-look="…"]`, so a page without the cookie is drawn by sections 1 to 16 alone, as before.
- `src/__tests__/looks.test.ts`: reads the compiled stylesheet and checks that nothing in section 17 applies without a look, that hover rules are gated to a pointer that can hover, that each look's text and accent colours read on its surfaces (WCAG 2.x AA), and that the three differ in type, colour, corners, shadows and spacing.
