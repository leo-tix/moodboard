import { Caveat, Instrument_Serif, Oswald } from "next/font/google";

// Polices supplémentaires des planches (sélecteur de police du texte).
// Chargées via next/font (auto-hébergées, sans requête vers Google au runtime)
// et exposées en variables CSS sur <html> (voir app/layout.tsx) : la liste
// curée et ses helpers vivent dans ./fonts.ts, sans dépendance à next/font,
// pour rester importables côté client ET serveur (validateur zod).
//
// `preload: false` : ces fichiers ne sont téléchargés que lorsqu'un texte les
// utilise réellement (règle @font-face déclarée, fichier chargé à la demande)
// — aucune page ne paie leur poids si elle n'en affiche pas. Les polices
// sans / serif / mono réutilisent celles déjà déclarées dans app/layout.tsx
// (Geist, Fraunces, Geist Mono).

export const moodboardHandFont = Caveat({
  variable: "--font-mb-hand",
  subsets: ["latin"],
  preload: false,
});

export const moodboardDisplayFont = Oswald({
  variable: "--font-mb-display",
  subsets: ["latin"],
  preload: false,
});

export const moodboardElegantFont = Instrument_Serif({
  variable: "--font-mb-elegant",
  weight: "400",
  style: ["normal", "italic"],
  subsets: ["latin"],
  preload: false,
});

/** Classes à poser sur <html> : déclarent les variables CSS ci-dessus. */
export const moodboardFontVariables = [
  moodboardHandFont.variable,
  moodboardDisplayFont.variable,
  moodboardElegantFont.variable,
].join(" ");
