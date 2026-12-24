// Dates : un chiffre faux ne se voit pas. Relecture, vote, doute affiché.
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { ImagePreparee } from "@/lib/capture/ocrImage";
import { versPgm } from "@/lib/capture/ocrImage";
import { lignesFiables, type BlocBrut } from "@/lib/capture/ocrLignes";
import { dessins35, DOUTE, etirer, relireNombres, trancher } from "@/lib/capture/ocrNombres";
import { composerTexte, corrigerLecture, lignesDepuisTexte } from "@/lib/capture/texte";
import { sanitizeRichText } from "@/lib/security/sanitizeHtml";

// Chiffres tracés à la main, sans dépendre des polices de la machine. Le 3 a le
// sommet plat (« Ʒ ») : c'est lui que le moteur prend pour un 5.
const TRACES: Record<string, string> = {
  1: "M6 4 L10 1 V29", 9: "M15 9 A6 7 0 1 0 15 11 V18 Q15 28 6 29", 7: "M2 2 H16 L7 29",
  3: "M2 2 H15 L8 12 Q16 12 16 20 Q16 29 8 29 Q3 29 1 26", 5: "M15 2 H5 L4 13 Q16 10 16 20 Q16 29 8 29 Q3 29 1 26",
};
async function dessiner(nombre: string, large = 1, penche = 0) {
  const w = Math.round(150 * large), h = 60;
  const corps = [...nombre].map((c, i) => `<path transform="translate(${i * 24},0)" d="${TRACES[c]}"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#fff"/><g transform="scale(${large},1) translate(24,14) skewX(${-penche})" fill="none" stroke="#000" stroke-width="3.4">${corps}</g></svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}
const bloc = (text: string, w: number, h: number): BlocBrut[] => {
  const bbox = { x0: 10, y0: 10, x1: w - 10, y1: h - 10 };
  return [{ paragraphs: [{ lines: [{ bbox, words: [{ text, confidence: 97, bbox }] }] }] }];
};

describe("dessin des 3 et des 5", () => {
  it.each([[1, 0], [0.6, 0], [1, 12], [0.7, 10]])("largeur %s, penché de %s°", async (large, penche) => {
    // Le texte lu ne compte pas : seul le dessin décide.
    expect(dessins35(await dessiner("1973", large, penche), "1975")?.[3]).toBe("3");
    expect(dessins35(await dessiner("1975", large, penche), "1973")?.[3]).toBe("5");
  });
  it("découpe illisible → pas d'avis", async () => {
    expect(dessins35(await dessiner("1973"), "(1893-1973)")).toBeNull();
  });
});

describe("trancher", () => {
  it.each([
    ["accord", "1926", ["1926", "1926", "1926"], null, "1926", false],
    ["un 3 lu 5, le dessin et une relecture le disent", "1975", ["1973", "1975", "1975"], ["5", "5", "5", "3"], "1973", false],
    ["un vrai 5 mal relu reste un 5", "1975", ["1975", "1973", "1973"], ["?", "?", "?", "5"], "1975", false],
    ["le dessin contredit toutes les lectures", "1975", ["1975", "1975", "1975"], ["?", "?", "?", "3"], "1973", true],
    ["3 ou 5, dessin muet", "1975", ["1973", "1975", "1975"], null, "1975", true],
    ["autre chiffre, une voix isolée", "1906", ["1906", "1906", "1908"], null, "1906", false],
    ["autre chiffre, désaccord", "1906", ["1908", "1908", "1906"], null, "1906", true],
    ["relectures ratées : une seule voix ne suffit pas", "1926", [null, null, null], null, "1926", true],
  ] as const)("%s", (_, lu, relus, dessin, nombre, doute) => {
    expect(trancher(lu, [...relus], dessin && [...dessin])).toEqual({ nombre, doute });
  });
  it("trop peu de pixels : un 5 que rien ne confirme est douteux, un 3 non", () => {
    expect(trancher("1950", ["1950", "1950"], null, true).doute).toBe(true);
    expect(trancher("1930", ["1930", "1930"], null, true).doute).toBe(false);
  });
});

describe("relireNombres", () => {
  const relire = async (vrai: string, lu: string, reponses: string[]) => {
    const img = await dessiner(vrai);
    const prep = { pgm: versPgm(img), width: img.width, height: img.height, echelle: 1 } as ImagePreparee;
    const blocs = bloc(lu, img.width, img.height);
    let n = 0;
    await relireNombres(prep, blocs, async (_p, psm) => { expect(psm).toBe(8); return bloc(reponses[n++ % reponses.length], 100, 50); });
    return { texte: blocs[0].paragraphs[0].lines[0].words[0].text, n };
  };
  it("corrige dans le mot, ponctuation gardée", async () => {
    expect(await relire("1973", "1975,", ["1973", "1975", "1975"])).toEqual({ texte: "1973,", n: 3 });
    expect((await relire("1975", "1975,", ["1973", "1975", "1975"])).texte).toBe("1975,");
  });
  it("deux relectures de plus avant de douter", async () => {
    expect(await relire("1973", "1975", ["1975"])).toEqual({ texte: `${DOUTE}1973`, n: 5 });
  });
  it("ne touche ni aux cotes ni aux mesures", async () => {
    expect(await relire("1973", "00053", ["1973"])).toEqual({ texte: "00053", n: 0 });
  });
  it("étire sans déborder", () => {
    const g = etirer({ data: new Uint8Array(200).fill(0), width: 20, height: 10 }, 1.5, 0.8, true);
    expect([g.width, g.height, g.data.length]).toEqual([54, 32, 54 * 32]);
    expect(g.data[16 * 54 + 27]).toBe(0);
  });
});

describe("doute affiché", () => {
  // lignesDepuisTexte rogne les blancs de tête, marque comprise : on la pose après.
  const composer = (t: string) => composerTexte(lignesDepuisTexte(t.replaceAll(DOUTE, "§")).map((l) => ({ ...l, texte: l.texte.replaceAll("§", DOUTE) })))!;
  it("la marque survit au tri des lignes et au nettoyage du serveur", () => {
    expect(lignesFiables(bloc(`${DOUTE}1973`, 200, 60))[0].texte).toBe(`${DOUTE}1973`);
    const { html, brut } = composer(`Le peintre quitte la ville en ${DOUTE}1973, puis il y revient avec les siens pour travailler\net il expose dans une galerie de la rive droite.`);
    expect(html).toContain("en 1973\u00a0?, puis");
    expect(brut).toContain("en 1973\u00a0?, puis");
    expect(sanitizeRichText(html).replaceAll("&nbsp;", "\u00a0")).toBe(html);
  });
  it("une année douteuse n'entre pas dans les champs de l'œuvre", () => {
    const cartel = (d: string) => composer(`Camille CLAUDEL\n(1864-1943)\nLa Valse, ${d}1893\nBronze\n43 x 23 x 34 cm`);
    expect(cartel("").champs).toMatchObject({ artworkTitle: "La Valse", dateText: "1893" });
    const { champs, genre, html } = cartel(DOUTE);
    expect(genre).toBe("cartel");
    expect(champs).toMatchObject({ artworkTitle: "La Valse", artist: "Camille CLAUDEL", medium: "Bronze" });
    expect(champs!.dateText).toBeUndefined();
    expect(JSON.stringify(champs)).not.toMatch(/1893|\u2007/);
    expect(html).toContain("1893\u00a0?");
  });
  it("année douteuse seule sur sa ligne", () => {
    const { champs, html } = composer(`La Valse\n${DOUTE}1893\nCamille Claudel\n(1864-1943)\nBronze`);
    expect(champs!.dateText).toBeUndefined();
    expect(html).toContain("1893\u00a0?");
  });
});

describe("accents perdus", () => {
  const lire = (t: string) => corrigerLecture(lignesDepuisTexte(t))[0].texte;
  it("rendus aux mots qui n'existent qu'accentués", () => {
    expect(lire("dans les annees 1930, une toile transformee par des elements et prét à être inachevee"))
      .toBe("dans les années 1930, une toile transformée par des éléments et prêt à être inachevée");
  });
  it("ni à l'anglais, ni aux mots voisins", () => {
    for (const t of ["In the elements of the experience was his committee", "Le visage est modelé dans la terre et référencé par son auteur"]) expect(lire(t)).toBe(t);
  });
});
