// Détection du cadre sur scènes synthétiques à vérité connue, puis, si leur
// dossier est fourni, sur de vraies photos de musée (jamais versionnées) :
//   PHOTOS_VISITE=/chemin npx vitest run tests/capture-vision
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { detecterCadrePixels, scoreTextePixels } from "../../lib/capture/detection";
import { cadreValide } from "../../lib/capture/geometrie";
import type { Point } from "../../lib/capture/types";
import { coupe, genererScene, IMAGE, intersection, iou, type Genre } from "./generateur";

describe("detecterCadrePixels — scènes synthétiques", () => {
  // Graines jamais vues pendant le réglage du classement. Par lots, pour ne pas
  // monopoliser la boucle d'événements de vitest. Taux de référence sur 2100
  // scènes de 480 px : 1,3 % de cadres faux, 90 % de détection.
  const LOTS = 6, PAR_LOT = 25, GRAINE = 900_000;
  const total = { faux: [] as string[], coupes: 0, uniques: 0, justes: 0 };
  it.each(Array.from({ length: LOTS }, (_, i) => i))("lot %i", (lot) => {
    for (let i = 0; i < PAR_LOT; i++) {
      const graine = GRAINE + lot * PAR_LOT + i, s = genererScene(graine, { grandCote: 360 });
      const { cadre, confiance } = detecterCadrePixels(s);
      expect(confiance).toBeGreaterThanOrEqual(0);
      expect(confiance).toBeLessThanOrEqual(1);
      const verite = s.verite && intersection(s.verite, IMAGE);
      const unique = !!verite && !["tronque", "remplie"].includes(s.genre) && !s.ambigu;
      if (unique) total.uniques++;
      if (!cadre) continue;
      expect(cadreValide(cadre)).toBe(true);
      const bon = !!verite && iou(verite, cadre) >= 0.85;
      if (!bon) total.faux.push(`${graine} ${s.notes}`);
      if (bon && unique) total.justes++;
      if (!s.contenu || coupe(s.contenu, cadre) > 0.02) total.coupes++;
    }
  }, 30_000);
  it("trouve le bon cadre, et s'abstient plutôt que de se tromper", () => {
    const n = LOTS * PAR_LOT;
    console.info(`cadre faux ${total.faux.length}/${n}, œuvre rognée ${total.coupes}/${n}, détection ${total.justes}/${total.uniques}`, total.faux);
    expect(total.faux.length).toBeLessThanOrEqual(3);
    expect(total.coupes).toBeLessThanOrEqual(2);
    expect(total.justes / total.uniques).toBeGreaterThan(0.75);
  });

  it.each<Genre>(["remplie", "sculpture", "vide", "interieur", "mural"])("ne recadre pas : %s", (genre) => {
    let faux = 0;
    for (let i = 0; i < 8; i++) if (detecterCadrePixels(genererScene(910_000 + i, { genre, grandCote: 320 })).cadre) faux++;
    expect(faux).toBeLessThanOrEqual(1);
  }, 30_000);

  it("supporte les images dégénérées", () => {
    for (const [w, h] of [[1, 1], [3, 200], [320, 240]]) {
      const data = new Uint8ClampedArray(w * h * 4);
      expect(detecterCadrePixels({ data, width: w, height: h }).cadre).toBeNull();
      expect(scoreTextePixels({ data, width: w, height: h })).toBe(0);
    }
  });
});

describe("scoreTextePixels", () => {
  const scores = (genre: Genre, n: number) =>
    Array.from({ length: n }, (_, i) => scoreTextePixels(genererScene(920_000 + i, { genre, grandCote: 480 })));
  it("un texte mural passe, une œuvre ou une salle non", () => {
    expect(scores("mural", 6).filter((s) => s > 0.35).length).toBeGreaterThanOrEqual(5);
    for (const g of ["sculpture", "interieur", "vide"] as const) expect(Math.max(...scores(g, 3))).toBeLessThan(0.35);
    expect(scores("toile", 6).filter((s) => s > 0.6).length).toBeLessThanOrEqual(1);
  }, 30_000);
});

// ── Vraies photos ────────────────────────────────────────────────────────────

const dossier = process.env.PHOTOS_VISITE ?? "";
const attendu: Record<string, { nature: string; cadre: [number, number][] | null }> =
  dossier && existsSync(path.join(dossier, "attendu.json"))
    ? JSON.parse(readFileSync(path.join(dossier, "attendu.json"), "utf8")) : {};
const ids = Object.keys(attendu).filter((k) => !k.startsWith("_"));

describe.skipIf(!ids.length)("vraies photos de visite", () => {
  it.each(ids.length ? ids : ["(absentes)"])("%s", async (id) => {
    const lire = async (cote: number) => {
      const { data, info } = await sharp(path.join(dossier, `${id}.jpg`)).rotate()
        .resize(cote, cote, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      return { data, width: info.width, height: info.height };
    };
    for (const cote of [960, 640]) {
      const img = await lire(cote), { cadre } = detecterCadrePixels(img), juste = attendu[id].cadre;
      if (!juste) { expect(cadre).toBeNull(); continue; }
      const [w, h] = img.width > img.height ? [2000, 1506] : [1506, 2000];
      const verite: Point[] = juste.map(([x, y]) => ({ x: x / w, y: y / h }));
      expect(cadre).not.toBeNull();
      expect(iou(verite, cadre!)).toBeGreaterThan(0.9);
    }
    const score = scoreTextePixels(await lire(1100));
    if (attendu[id].nature === "texte") expect(score).toBeGreaterThan(0.6);
    else expect(score).toBeLessThan(0.45);
  }, 30_000);
});
