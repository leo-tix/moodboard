import { describe, expect, it } from "vitest";
import { ecrireMeta, lireAnnexes, lireRecadrage } from "@/lib/image/metadonnees";
import { normaliserCadre } from "@/lib/image/recadrage";
import { CADRE_PLEIN } from "@/lib/capture/geometrie";
import { clesImage } from "@/lib/storage/nettoyage";
import { normaliserPrise } from "@/lib/visits/placerTuile";
import { legendeDepuisChamps } from "@/lib/visits/enrichissement";
import { buildBentoLayout, type BentoSourceVisit } from "@/lib/visits/journalItems";

const recadrage = { originalKey: "images/o.webp", cadre: CADRE_PLEIN, originalSize: 10, width: 4, height: 3 };

describe("métadonnées d'image", () => {
  it("aller-retour, champs voisins conservés, champs vides retirés", () => {
    const m = ecrireMeta({ autre: 1 }, { recadrage, annexes: [{ key: "k", size: 2 }], capture: { texte: undefined } });
    expect(lireRecadrage(m)).toEqual(recadrage);
    expect(lireAnnexes(m)).toEqual([{ key: "k", size: 2 }]);
    expect(ecrireMeta(m, { recadrage: null, annexes: [] })).toEqual({ autre: 1 });
  });
  it("tolère n'importe quoi", () => {
    for (const v of [null, 3, "x", [], { recadrage: 1, annexes: {} }]) {
      expect(lireRecadrage(v)).toBeNull();
      expect(lireAnnexes(v)).toEqual([]);
    }
  });
  it("clesImage couvre original et annexes, sans doublon", () => {
    const exifData = ecrireMeta({}, { recadrage, annexes: [{ key: "thumbs/v.webp", size: 1 }] });
    expect(clesImage({ storageKey: "images/a.webp", thumbnailKey: null, exifData }).sort())
      .toEqual(["images/a.webp", "images/o.webp", "thumbs/v.webp"]);
  });
  it("un cadre plein vaut « pas de recadrage »", () => expect(normaliserCadre(CADRE_PLEIN)).toBeNull());
});

describe("normaliserPrise", () => {
  it("garde une heure plausible, remplace une horloge folle", () => {
    const n = Date.now() - 1e6;
    expect(normaliserPrise(String(n))).toBe(n);
    for (const v of ["", "abc", null, 0, Date.now() + 1e10]) expect(Math.abs(normaliserPrise(v) - Date.now())).toBeLessThan(1000);
  });
});

describe("legendeDepuisChamps", () => {
  it("prend la première année plausible", () => {
    expect(legendeDepuisChamps({ artworkTitle: " T ", dateText: "v. 1890" })).toEqual({ titre: "T", annee: 1890 });
    expect(legendeDepuisChamps({ artist: "A", dateText: "1503-1519" })).toEqual({ auteur: "A", annee: 1503 });
    expect(legendeDepuisChamps({ artist: "A", dateText: "inv. 189045" })).toEqual({ auteur: "A" });
  });
  it("ne légende pas avec une date seule", () => expect(legendeDepuisChamps({ dateText: "1890" })).toBeUndefined());
});

describe("filet de sécurité de buildBentoLayout", () => {
  it("ordonne par date les contenus absents, tous types confondus", () => {
    const d = (n: number) => new Date(1.7e12 + n);
    const vide = { embeds: [], palettes: [], tickets: [], sketches: [], highlights: [], checklists: [], timelines: [], cartels: [] };
    const visite: BentoSourceVisit = {
      ...vide,
      journalLayout: [{ type: "note", id: "z", w: 2, h: 1 }],
      inspirations: [3, 1].map((n) => ({ id: `cap_${n}`, title: "", author: null, year: null, visitOrder: 0, createdAt: d(n), images: [] })),
      noteBlocks: [{ id: "z", content: "", order: 0, createdAt: d(9) }, { id: "n2", content: "", order: 0, createdAt: d(2) }],
      audioClips: [],
      mapBlocks: [{ id: "sansDate", locationName: "", latitude: 0, longitude: 0 }],
    };
    const l = buildBentoLayout(visite);
    expect(l.map((t) => t.id)).toEqual(["z", "cap_1", "n2", "cap_3", "sansDate"]);
    expect(l[1].prisLe).toBe(d(1).getTime());
    expect(l[2].prisLe).toBeUndefined();
  });
});
