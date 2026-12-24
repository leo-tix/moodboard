// Lecture RÉELLE avec le moteur embarqué, sur des photos synthétiques (biais,
// ombre, petit texte), sans réseau. Les vraies photos de visite, personnelles,
// ne sont pas dans le dépôt : PHOTOS_REELLES=<dossier avec attendu.json>.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/capture/vision", () => ({ detecterCadre: vi.fn(), redresser: vi.fn() }));

import { estTexte } from "@/lib/capture/analyse";
import { _brancherMoteur, arreterOcr, lireImage, Moteur, OCR_VERSION } from "@/lib/capture/ocr";
import { preparerImage } from "@/lib/capture/ocrImage";

const web = path.resolve(__dirname, "../..");
const langPath = path.join(web, "public/ocr", OCR_VERSION);
const options = () => ({
  langPath,
  ouvrir: () => {
    const w = new Worker(path.join(realpathSync(path.join(web, "node_modules/tesseract.js")), "src/worker-script/node/index.js"), { stderr: true, stdout: true });
    return {
      envoyer: (m: unknown) => w.postMessage(m),
      ecouter: (msg: (m: never) => void, err: (e: Error) => void) => { w.on("message", (m) => msg(m as never)); w.on("error", err); },
      fermer: () => { void w.terminate(); },
    };
  },
});

async function lire(fichier: string) {
  const { data, info } = await sharp(fichier).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const l = await lireImage(preparerImage(data, info.width, info.height), { rangeesMin: 2 });
  return { ...l, nature: l.texte && estTexte(l.preuves, l.texte.genre === "cartel") ? "texte" : "oeuvre" };
}
const fixture = (n: string) => lire(path.join(__dirname, "images", `${n}.jpg`));

/** Taux d'erreur caractères, ponctuation typographique et espaces neutralisés. */
export function tauxErreur(reference: string, lu: string): number {
  const n = (s: string) => s.replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2").replace(/-\n/g, "-").replace(/[’‘]/g, "'").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
  const a = n(reference), b = n(lu);
  let v = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const w = [i];
    for (let j = 1; j <= b.length; j++) w[j] = Math.min(v[j] + 1, w[j - 1] + 1, v[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    v = w;
  }
  return v[b.length] / a.length;
}

beforeAll(() => {
  execFileSync("node", [path.join(web, "scripts/copier-ocr.mjs")]);
  _brancherMoteur(options);
}, 30_000);
afterAll(() => { arreterOcr(); });

describe("lecture embarquée", () => {
  it("cartel photographié de biais, fond clair", async () => {
    const r = await fixture("c2_persp");
    expect(r.nature).toBe("texte");
    expect(r.texte).toMatchObject({
      genre: "cartel",
      champs: { artworkTitle: "La Liseuse", artist: "Jean-Baptiste Camille Corot", dateText: "1865-1870", medium: "Huile sur carton marouflé sur bois" },
    });
    // Rien n'est perdu : même la provenance, qui n'a pas de champ.
    expect(r.texte!.html).toContain("Legs de Louis Michonis, 1903");
  }, 20_000);

  it("petit cartel développé", async () => {
    const r = await fixture("c3_petit");
    expect(r.nature).toBe("texte");
    expect(r.texte!.champs).toMatchObject({ artworkTitle: "La Valse", artist: "Camille CLAUDEL" });
    expect(r.texte!.html).toContain("ajoutée à la demande de l'inspecteur des Beaux-Arts.</p>");
  }, 20_000);

  it("panneau en deux colonnes, de biais : colonnes lues l'une après l'autre", async () => {
    const r = await fixture("p3_persp");
    expect(r.nature).toBe("texte");
    const { html, genre } = r.texte!;
    expect(genre).toBe("panneau");
    expect(html).toContain("<h2>De la sculpture à la peinture</h2>");
    expect(html).toContain("les liens qui unissaient le peintre à ses contemporains, ainsi que la réception de son œuvre");
    expect(html.indexOf("janvier 1920.")).toBeLessThan(html.indexOf("From Sculpture to Painting"));
  }, 25_000);

  it("panneau avec forte ombre", async () => {
    const r = await fixture("p2_ombre");
    expect(r.nature).toBe("texte");
    expect(r.texte!.html).toMatch(/^<h2>LES ANNÉES PARISIENNES<\/h2><p>Né à Livourne en 1884, .* pierre calcaire\.<\/p><p>À partir de 1915/);
  }, 25_000);

  it("un tableau avec son cartel à côté reste une œuvre", async () => {
    const r = await fixture("o4cartel_net");
    expect(r.texte).not.toBeNull(); // le cartel est bien lu…
    expect(r.nature).toBe("oeuvre"); // … mais ce n'est pas le sujet
  }, 20_000);

  it("une affiche reste une œuvre", async () => {
    expect((await fixture("o6affiche_net")).nature).toBe("oeuvre");
  }, 20_000);

  it("un moteur bloqué est tué, sans laisser d'attente en suspens", async () => {
    const fermer = vi.fn();
    await expect(Moteur.demarrer({ langPath, ouvrir: () => ({ envoyer: () => {}, ecouter: (_m, err) => { setTimeout(() => err(new Error("mort")), 5); }, fermer }) })).rejects.toThrow("mort");
    expect(fermer).toHaveBeenCalledOnce();
  });
});

const reelles = process.env.PHOTOS_REELLES;
describe.skipIf(!reelles || !existsSync(path.join(reelles, "attendu.json")))("vraies photos", () => {
  const attendu = reelles && existsSync(path.join(reelles, "attendu.json"))
    ? Object.entries(JSON.parse(readFileSync(path.join(reelles, "attendu.json"), "utf8")) as Record<string, { nature: string }>).filter(([k]) => !k.startsWith("_"))
    : [];
  const cer: Record<string, number> = { 37135: 0.02, 37136: 0.05 };
  it.each(attendu)("%s", async (nom, a) => {
    const r = await lire(path.join(reelles!, `${nom}.jpg`));
    expect(r.nature).toBe(a.nature);
    if (cer[nom]) expect(tauxErreur(readFileSync(path.join(reelles!, `${nom}.txt`), "utf8"), r.texte!.brut)).toBeLessThan(cer[nom]);
  }, 60_000);
});
