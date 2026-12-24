// À part de recadrage.ts : les routes qui ne traitent pas d'image (mémos, mise
// en page) les importent sans embarquer sharp — 17 Mo par fonction chez Vercel.

/** Refus définitif, message prêt pour l'interface. */
export class RefusImage extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
/** Modification simultanée : la même demande, refaite, passera. */
export class ConflitImage extends Error {}
/** Fichier reçu inexploitable, message prêt pour l'interface (422). */
export class ImportDecodeError extends Error {}
