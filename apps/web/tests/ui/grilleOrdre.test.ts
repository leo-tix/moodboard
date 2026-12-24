import { describe, expect, it } from "vitest";
import { perteAuRemplissage, placerDansLOrdre, rangeesDeGrille, type TuileAPlacer } from "@/lib/visits/grilleOrdre";

const photo = (cle: string, w: 1 | 2 = 1, h = 1): TuileAPlacer => ({ cle, type: "image", w, h, autoHauteur: false });
const texte = (cle: string, w: 1 | 2 = 2, h = 2): TuileAPlacer => ({ cle, type: "note", w, h, autoHauteur: true });
const titre = (cle: string): TuileAPlacer => ({ cle, type: "separator", w: 2, h: 1, autoHauteur: false });

/** Pose les tuiles comme le navigateur sans `dense` (CSS Grid § 8.5, 2 colonnes). */
function poser(tuiles: TuileAPlacer[]) {
  const places = placerDansLOrdre(tuiles);
  const prises = new Set<string>();
  const libre = (l: number, c: number, w: number, h: number) => {
    for (let y = l; y < l + h; y++) for (let x = c; x < c + w; x++) if (x > 1 || prises.has(`${y}:${x}`)) return false;
    return true;
  };
  let l = 0, c = 0;
  const debuts: { cle: string; l: number; c: number }[] = [];
  for (const t of tuiles) {
    const { w, h } = places.get(t.cle)!;
    while (!libre(l, c, w, h)) { c++; if (c > 1) { c = 0; l++; } }
    for (let y = l; y < l + h; y++) for (let x = c; x < c + w; x++) prises.add(`${y}:${x}`);
    debuts.push({ cle: t.cle, l, c });
  }
  const hauteur = 1 + Math.max(-1, ...[...prises].map((p) => Number(p.split(":")[0])));
  return { places, debuts, trous: hauteur * 2 - prises.size };
}

describe("placerDansLOrdre", () => {
  it("photo, cartel, photo : la 3e prise reste après le cartel", () => {
    const { places, debuts, trous } = poser([photo("a"), texte("cartel"), photo("b"), photo("c")]);
    expect(debuts.map((d) => d.cle)).toEqual(["a", "cartel", "b", "c"]);
    expect(places.get("a")).toEqual({ w: 2, h: 1, entiere: true });
    expect(places.get("b")).toEqual({ w: 1, h: 1 });
    expect(trous).toBe(0);
  });

  it("deux photos avant un texte : formats inchangés", () => {
    const { places } = poser([photo("a"), photo("b"), texte("t")]);
    expect(places.get("a")).toEqual({ w: 1, h: 1 });
    expect(places.get("b")).toEqual({ w: 1, h: 1 });
  });

  it("trois photos avant un texte : la 3e, sans voisine, prend la rangée", () => {
    const { places, trous } = poser([photo("a"), photo("b"), photo("c"), texte("t")]);
    expect(places.get("b")).toEqual({ w: 1, h: 1 });
    expect(places.get("c")).toEqual({ w: 2, h: 1, entiere: true });
    expect(trous).toBe(0);
  });

  it("formats inégaux côte à côte : la plus courte s'allonge", () => {
    const { places, trous } = poser([photo("a", 1, 2), photo("b"), texte("t")]);
    expect(places.get("b")).toEqual({ w: 1, h: 2 });
    expect(trous).toBe(0);
  });

  it("dernière tuile seule : elle garde son format, la suivante viendra à côté", () => {
    expect(poser([texte("t"), photo("a")]).places.get("a")).toEqual({ w: 1, h: 1 });
  });

  it("un titre de section ferme la rangée comme un bloc pleine largeur", () => {
    expect(poser([photo("a"), titre("s"), photo("b")]).places.get("a")).toEqual({ w: 2, h: 1, entiere: true });
  });

  it("un mémo seul s'élargit sans grandir", () => {
    const memo: TuileAPlacer = { cle: "m", type: "audio", w: 1, h: 1, autoHauteur: false };
    expect(poser([memo, texte("t")]).places.get("m")).toEqual({ w: 2, h: 1 });
  });

  it("une photo n'est jamais étirée au-delà de trois lignes", () => {
    expect(poser([texte("long", 1, 9), photo("a"), texte("t")]).places.get("a")).toEqual({ w: 1, h: 3 });
  });

  it("trois photos verticales : la dernière, sans voisine, prend la rangée", () => {
    const { places, trous } = poser([photo("a", 1, 2), photo("b", 1, 2), photo("c", 1, 2), texte("t")]);
    expect(places.get("c")).toEqual({ w: 2, h: 1, entiere: true });
    expect(trous).toBe(0);
  });

  it("l'élargissement ne dépend pas des hauteurs mesurées (sinon la mesure oscillerait)", () => {
    for (const h of [1, 2, 5, 9]) {
      const { places } = poser([texte("a", 1, h), texte("b", 2, 1), texte("c", 1, h), photo("d"), titre("s")]);
      expect(places.get("a")!.w).toBe(2);
      expect(places.get("c")!.w).toBe(1);
      expect(poser([photo("a"), photo("b"), texte("c", 1, h), titre("s")]).places.get("c")!.w).toBe(2);
    }
  });

  it("carnets au hasard : ordre toujours respecté, aucun trou avant la fin avec des formats de 1 ou 2 lignes", () => {
    let graine = 7;
    const de = (n: number) => { graine = (graine * 1103515245 + 12345) % 2147483648; return Math.floor((graine / 2147483648) * n); };
    for (let essai = 0; essai < 400; essai++) {
      const tuiles = Array.from({ length: 1 + de(14) }, (_, i) =>
        de(3) ? photo(`p${i}`, (1 + de(2)) as 1 | 2, 1 + de(2)) : texte(`t${i}`, (1 + de(2)) as 1 | 2, 1 + de(2)));
      const { debuts, trous } = poser([...tuiles, titre("fin")]);
      for (let i = 1; i < debuts.length; i++) {
        const [a, b] = [debuts[i - 1], debuts[i]];
        expect(b.l * 2 + b.c).toBeGreaterThan(a.l * 2 + a.c);
      }
      expect(trous).toBe(0);
      // Une rangée à la hauteur d'une image ne contient qu'elle.
      const suite = [...tuiles, titre("fin")];
      const { places } = poser(suite);
      const rangees = rangeesDeGrille(suite.map((t) => places.get(t.cle)!));
      const imagesSeules = debuts.filter((d) => places.get(d.cle)!.entiere).map((d) => d.l);
      expect(rangees.flatMap((r, i) => (r === "image" ? [i] : []))).toEqual(imagesSeules);
    }
  });
});

describe("images entières", () => {
  it("un format choisi (Large, Grand) n'est pas touché", () => {
    const { places } = poser([photo("large", 2, 1), photo("grand", 2, 2), texte("t")]);
    expect(places.get("large")).toEqual({ w: 2, h: 1 });
    expect(places.get("grand")).toEqual({ w: 2, h: 2 });
  });

  it("seule la rangée de l'image isolée change de hauteur", () => {
    const tuiles = [photo("a"), photo("b"), photo("c"), texte("t")];
    const { places } = poser(tuiles);
    expect(rangeesDeGrille(tuiles.map((t) => places.get(t.cle)!))).toEqual(["ligne", "image", "ligne", "ligne"]);
  });

  it("perte au remplissage : nulle à rapport égal, symétrique sinon", () => {
    expect(perteAuRemplissage(1.5, 1.5)).toBe(0);
    expect(perteAuRemplissage(0.75, 1.5)).toBeCloseTo(0.5);
    expect(perteAuRemplissage(1.5, 0.75)).toBeCloseTo(0.5);
  });
});
