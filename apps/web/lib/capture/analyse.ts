// Œuvre ou texte ? Décision automatique, sur l'appareil (docs/capture-visite.md).
import type { AnalyseCapture, Cadre, ModeCapture } from "./types";
import { apresTempsActif, lireTexteDetaille, ocrDisponible, type Lecture, type Preuves } from "./ocr";
import { detecterCadre } from "./vision";

export type EtapeAnalyse = "cadre" | "texte" | "fini";

const REPLI: AnalyseCapture = { nature: "oeuvre", cadre: null, confianceCadre: 0 };
/** Garde-fou : la photo part de toute façon, l'analyse ne doit jamais la retenir. */
const DELAI_MS = 110_000;

/**
 * La photo est-elle celle d'un TEXTE ? Il ne suffit pas d'y lire des mots : une
 * affiche, un collage de journaux ou un tableau avec son cartel à côté en
 * contiennent. Ce qui les trahit est le reste de l'image — autour d'un cartel
 * ou d'un panneau, il n'y a qu'un mur (`decor` ≈ 0).
 *
 * En cas de doute : œuvre. La photo est gardée telle quelle et se convertit en
 * texte d'un geste, alors qu'une œuvre changée en texte disparaîtrait du regard.
 */
export function estTexte(p: Preuves, cartelReconnu: boolean): boolean {
  if (p.confiance < 0.6) return false;
  if (p.mots >= 80) {
    // Panneau : il peut être photographié avec un visiteur, un tableau voisin.
    return p.lignes >= 6 && p.confiance >= 0.75 && (p.decor <= 0.12 || p.surface > p.decor);
  }
  // Technique, dimensions ou dates reconnues : on tolère un bout de cadre dans le champ.
  if (cartelReconnu) return p.mots >= 5 && p.lignes >= 2 && p.decor <= 0.15;
  return p.decor <= 0.09 && p.mots >= 12 && p.lignes >= 3;
}

async function analyser(blob: Blob, mode: ModeCapture, onEtape?: (e: EtapeAnalyse) => void): Promise<AnalyseCapture> {
  const cadrer = async (): Promise<AnalyseCapture> => {
    onEtape?.("cadre");
    const { cadre, confiance } = await detecterCadre(blob);
    return { nature: "oeuvre", cadre: cadre as Cadre | null, confianceCadre: confiance };
  };
  if (mode === "oeuvre") return cadrer();

  // Le texte se lit sur la photo ENTIÈRE : beaucoup de panneaux sont imprimés à
  // même le mur, sans bord à détecter ; le redressement vient des lignes.
  let lecture: Lecture | null = null;
  if (ocrDisponible()) {
    onEtape?.("texte");
    // En automatique, moins de deux rangées de lettres : inutile de réveiller le moteur.
    lecture = await lireTexteDetaille(blob, { rangeesMin: mode === "auto" ? 2 : 1 }).catch((e) => { console.warn("[ocr]", e); return null; });
  }
  const texte = lecture?.texte;
  if (mode === "texte") {
    // Demandé explicitement : tout texte lisible fait l'affaire, sinon la photo reste entière.
    return texte && lecture!.preuves.mots >= 1 ? { nature: "texte", cadre: null, confianceCadre: 0, texte } : REPLI;
  }
  if (texte && estTexte(lecture!.preuves, texte.genre === "cartel")) {
    return { nature: "texte", cadre: null, confianceCadre: 0, texte };
  }
  return cadrer();
}

/** Ne lève jamais et rend toujours la main : au pire, une œuvre non recadrée. */
export function analyserCapture(
  blob: Blob,
  opts: { mode: ModeCapture; onEtape?: (e: EtapeAnalyse) => void },
): Promise<AnalyseCapture> {
  return new Promise((ok) => {
    let rendu = false;
    const rendre = (r: AnalyseCapture) => {
      if (rendu) return;
      rendu = true; stop();
      try { opts.onEtape?.("fini"); } catch { /* affichage seulement */ }
      ok(r);
    };
    const stop = apresTempsActif(DELAI_MS, () => rendre(REPLI));
    analyser(blob, opts.mode, opts.onEtape).then(rendre, () => rendre(REPLI));
  });
}
