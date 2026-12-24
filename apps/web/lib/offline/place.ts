// Écrire quand l'appareil est plein.
//
// Le stockage plein ne doit empêcher que de GARDER du nouveau, jamais d'envoyer
// ce qui est déjà là — c'est même l'envoi qui libérera la place.

import { purgerApercus } from "./apercus";
import { estQuotaDepasse } from "./http";
import { signalerPlein } from "./stockage";

/** Exécute une écriture ; si l'appareil est plein, sacrifie les vignettes
 *  (dérivées, donc refaisables) et réessaie une fois. */
export async function avecPlace<T>(ecrire: () => Promise<T>): Promise<T> {
  try {
    const r = await ecrire();
    signalerPlein(false);
    return r;
  } catch (err) {
    if (!estQuotaDepasse(err)) throw err;
    try {
      await purgerApercus(0);
      return await ecrire();
    } catch (encore) {
      if (estQuotaDepasse(encore)) signalerPlein(true);
      throw encore;
    }
  }
}

/**
 * Changements d'état que l'appareil a refusé d'écrire faute de place, gardés en
 * mémoire et réappliqués à chaque lecture jusqu'à ce qu'une écriture passe.
 * L'app fermée entre-temps, ils sont perdus : un envoi sera rejoué, sans doublon.
 */
export class Report<T> {
  private readonly dus = new Map<string, ((x: T) => unknown)[]>();

  appliquer(id: string, x: T): T {
    for (const f of this.dus.get(id) ?? []) f(x);
    return x;
  }
  retenir(id: string, f: (x: T) => unknown): void {
    this.dus.set(id, [...(this.dus.get(id) ?? []), f]);
  }
  solder(id: string): void { this.dus.delete(id); }
}
