# Typefaces

- `SchibstedGrotesk.woff2`: Schibsted Grotesk, variable weight 400 to 900, Latin subset, as published on Google Fonts.
- `JetBrainsMono.woff2`: JetBrains Mono, variable weight 100 to 800.

The three alternative looks (`docs/design-directions.md`) carry their own faces, loaded only when the `look` cookie asks for that look:

- `SourceSerif4.woff2`, `SourceSerif4-Italic.woff2`: Source Serif 4, variable weight 200 to 900, Latin subset (look A).
- `SourceSans3.woff2`: Source Sans 3, variable weight 200 to 900, Latin subset (look A).
- `Inter.woff2`: Inter, variable weight 100 to 900, Latin subset (look B).
- `Figtree.woff2`: Figtree, variable weight 300 to 900, Latin subset (look C).

All are licensed under the SIL Open Font License 1.1 (https://openfontlicense.org). The default faces are loaded in `src/site/fonts.ts` and the look faces in `src/site/look-fonts.ts`, with `next/font/local`, so no font host is called at build time or at run time.
