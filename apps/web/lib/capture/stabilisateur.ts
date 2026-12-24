// Contour affiché en direct dans le viseur : lisse les détections successives.
// PUR : aucune dépendance au DOM ni à l'horloge.
import type { Cadre } from "./types";

export interface OptionsStabilisateur {
  /** Détections concordantes avant d'afficher quoi que ce soit. */
  apparition?: number;
  /** Images sans détection tolérées avant de retirer le contour. */
  disparition?: number;
  /** Écart maximal d'un coin (fraction de l'image) pour parler du même cadre. */
  tolerance?: number;
}

const ecartMax = (a: Cadre, b: Cadre) =>
  Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));

export class StabilisateurCadre {
  private affiche: Cadre | null = null;
  private candidat: Cadre | null = null;
  private vus = 0;
  private manques = 0;
  private readonly apparition: number;
  private readonly disparition: number;
  private readonly tolerance: number;

  constructor(o: OptionsStabilisateur = {}) {
    this.apparition = Math.max(1, o.apparition ?? 3);
    this.disparition = Math.max(1, o.disparition ?? 4);
    this.tolerance = o.tolerance ?? 0.05;
  }

  /** Contour à afficher, ou null. */
  get courant(): Cadre | null { return this.affiche; }
  /** 0..1 : progression vers l'affichage, puis 1 ; décroît quand la détection se perd. */
  get stabilite(): number {
    if (this.affiche) return 1 - this.manques / (this.disparition + 1);
    return Math.min(1, this.vus / this.apparition);
  }

  /** Une image analysée → le contour à afficher maintenant. */
  ajouter(cadre: Cadre | null): Cadre | null {
    if (!cadre) {
      // Une image ratée au milieu d'une série n'annule pas toute la confirmation.
      this.vus = Math.max(0, this.vus - 1);
      if (!this.vus) this.candidat = null;
      return this.perdre();
    }
    if (this.affiche) {
      const e = ecartMax(cadre, this.affiche);
      if (e <= this.tolerance) {
        this.manques = 0; this.vus = 0; this.candidat = null;
        // Immobile : on fige le tremblement. Mouvement franc : on suit vite.
        this.affiche = melange(this.affiche, cadre, 0.25 + 0.6 * (e / this.tolerance));
        return this.affiche;
      }
    }
    // Nouveau cadre (ou téléphone qui bouge) : il doit se confirmer.
    if (this.candidat && ecartMax(cadre, this.candidat) <= this.tolerance) {
      this.candidat = melange(this.candidat, cadre, 0.5);
      this.vus++;
    } else {
      this.candidat = cadre;
      this.vus = 1;
    }
    if (this.vus >= this.apparition) {
      this.affiche = this.candidat;
      this.candidat = null; this.vus = 0; this.manques = 0;
      return this.affiche;
    }
    return this.perdre();
  }

  reinitialiser(): void {
    this.affiche = this.candidat = null;
    this.vus = this.manques = 0;
  }

  private perdre(): Cadre | null {
    if (this.affiche && ++this.manques > this.disparition) { this.affiche = null; this.manques = 0; }
    return this.affiche;
  }
}

function melange(a: Cadre, b: Cadre, t: number): Cadre {
  return a.map((p, i) => ({ x: p.x + (b[i].x - p.x) * t, y: p.y + (b[i].y - p.y) * t })) as unknown as Cadre;
}
