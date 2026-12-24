import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lecture } from "@/lib/capture/ocr";

const lire = vi.hoisted(() => vi.fn());
const detecter = vi.hoisted(() => vi.fn());
vi.mock("@/lib/capture/ocr", async (reel) => ({ ...(await reel<object>()), ocrDisponible: () => true, lireTexteDetaille: lire }));
vi.mock("@/lib/capture/vision", () => ({ detecterCadre: detecter }));
import { analyserCapture } from "@/lib/capture/analyse";

const cadre = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }];
const lecture = (p: Partial<Lecture["preuves"]>, genre: "cartel" | "panneau" = "panneau"): Lecture => ({
  texte: { html: "<p>x</p>", brut: "x", genre, confiance: 0.9 },
  preuves: { mots: 200, lignes: 20, surface: 0.2, decor: 0, rangees: 20, confiance: 0.9, ...p },
});
const blob = new Blob(["x"]);

beforeEach(() => { vi.useRealTimers(); lire.mockReset(); detecter.mockReset().mockResolvedValue({ cadre, confiance: 0.9 }); });

describe("analyserCapture", () => {
  it("mode œuvre : jamais d'OCR", async () => {
    expect(await analyserCapture(blob, { mode: "oeuvre" })).toEqual({ nature: "oeuvre", cadre, confianceCadre: 0.9 });
    expect(lire).not.toHaveBeenCalled();
  });
  it("mode texte illisible : la photo reste, entière", async () => {
    lire.mockResolvedValue({ ...lecture({}), texte: null });
    expect(await analyserCapture(blob, { mode: "texte" })).toEqual({ nature: "oeuvre", cadre: null, confianceCadre: 0 });
  });
  it.each([
    ["panneau", lecture({}), "texte"],
    ["cartel", lecture({ mots: 15, lignes: 5, decor: 0.07 }, "cartel"), "texte"],
    ["tableau et son cartel", lecture({ mots: 50, lignes: 10, surface: 0.01, decor: 0.27 }, "cartel"), "oeuvre"],
    ["collage de journaux", lecture({ mots: 12, lignes: 4, surface: 0.005, decor: 0.18, confiance: 0.72 }), "oeuvre"],
    ["toile avec une phrase", lecture({ mots: 5, lignes: 1, decor: 0.03 }), "oeuvre"],
    ["panneau à côté d'un tableau", lecture({ surface: 0.3, decor: 0.2 }), "texte"],
    ["rien", { ...lecture({}), texte: null }, "oeuvre"],
  ])("auto : %s", async (_, l, nature) => {
    lire.mockResolvedValue(l);
    const r = await analyserCapture(blob, { mode: "auto" });
    expect(r.nature).toBe(nature);
    expect(!!r.texte).toBe(nature === "texte");
  });
  it("ne lève jamais", async () => {
    lire.mockRejectedValue(new Error("wasm"));
    detecter.mockRejectedValue(new Error("worker"));
    expect(await analyserCapture(blob, { mode: "auto", onEtape: () => { throw new Error("ui"); } })).toEqual({ nature: "oeuvre", cadre: null, confianceCadre: 0 });
  });
  it("rend la main si l'analyse se bloque", async () => {
    vi.useFakeTimers();
    lire.mockReturnValue(new Promise(() => {}));
    const p = analyserCapture(blob, { mode: "auto" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect((await p).nature).toBe("oeuvre");
  });
});
