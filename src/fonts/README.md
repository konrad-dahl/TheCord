# Typefaces

- `SchibstedGrotesk.woff2`: Schibsted Grotesk, variable weight 400 to 900, Latin subset, as published on Google Fonts.
- `JetBrainsMono.woff2`: JetBrains Mono, variable weight 100 to 800.

Both are licensed under the SIL Open Font License 1.1 (https://openfontlicense.org); the text and copyright notice of each are in `SchibstedGrotesk-OFL.txt` and `JetBrainsMono-OFL.txt`, here and in `public/`. They are loaded in `src/app/layout.tsx` with `next/font/local`, so no font host is called at build time or at run time.
