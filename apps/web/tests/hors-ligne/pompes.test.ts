import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/capture/analyse", () => ({ analyserCapture: vi.fn() }));
vi.mock("@/lib/capture/vision", () => ({ redresser: vi.fn() }));

import { prochaineEtape } from "@/lib/offline/analyses";
import { estRefusDefinitif, estSessionExpiree, lireReponse } from "@/lib/offline/http";
import { estPresquePlein } from "@/lib/offline/stockage";
import type { OutboxItem } from "@/lib/offline/outbox";

const fiche = (id: string, x: Partial<OutboxItem> = {}): OutboxItem =>
  ({ id, kind: "capture", visitId: "v", createdAt: 1, attempts: 0, ...x });

describe("pompe d'analyse", () => {
  const suite = (l: OutboxItem[]) => { const s = prochaineEtape(l); return s && `${s.fiche.id}:${s.etape}`; };
  it("montre toute la rafale avant d'analyser", () => {
    expect(suite([fiche("a", { apercuPret: true }), fiche("b")])).toBe("b:apercu");
  });
  const analyse = { nature: "oeuvre" as const, cadre: null, confianceCadre: 0 };
  it("analyse l'original puis réduit, une capture jusqu'au bout avant la suivante", () => {
    expect(suite([fiche("a", { apercuPret: true }), fiche("b", { apercuPret: true })])).toBe("a:analyse");
    expect(suite([fiche("a", { apercuPret: true, analyse }), fiche("b", { apercuPret: true })])).toBe("a:reduction");
    expect(suite([fiche("a", { apercuPret: true, analyse, prete: true }), fiche("b", { apercuPret: true })])).toBe("b:analyse");
  });
  it("app tuée deux fois par l'analyse : réduit, puis réessaie", () => {
    expect(suite([fiche("a", { apercuPret: true, essais: { analyse: 1 } })])).toBe("a:analyse");
    expect(suite([fiche("a", { apercuPret: true, essais: { analyse: 2 } })])).toBe("a:reduction");
    expect(suite([fiche("a", { apercuPret: true, essais: { analyse: 2 }, prete: true })])).toBe("a:analyse");
  });
  it("une correction passe devant, et n'est pas perdue sur une capture déjà prête", () => {
    const correction = { vers: "texte" as const, id: "c" };
    expect(suite([fiche("a", { apercuPret: true }), fiche("b", { apercuPret: true, correction })])).toBe("b:correction");
    expect(suite([fiche("a", { apercuPret: true, analyse, prete: true, correction })])).toBe("a:correction");
  });
  it("traite les fiches déjà réduites de l'ancienne version", () => {
    expect(suite([fiche("a", { apercuPret: true, prete: true, essais: { reduction: 1 } })])).toBe("a:analyse");
  });
  it("renonce à un aperçu qui fait mourir l'application, sans bloquer la suite", () => {
    expect(suite([fiche("a", { essais: { apercu: 2 } })])).toBe("a:analyse");
  });
  it("ignore notes, mémos, captures analysées ou envoyées", () => {
    expect(suite([
      fiche("a", { note: true }), fiche("b", { kind: "memo" }),
      fiche("c", { analyse, prete: true }), fiche("d", { envoyeLe: 1 }),
    ])).toBeNull();
  });
});

describe("réponses du serveur", () => {
  const erreur = async (r: Response) => lireReponse(r, "Envoi").then(() => null, (e) => e);
  const html = (status: number) => new Response("<html>", { status, headers: { "content-type": "text/html" } });
  it("une page de connexion n'est pas un succès", async () => {
    expect(estSessionExpiree(await erreur(html(200)))).toBe(true);
    expect(estSessionExpiree(await erreur(Response.json({ error: "Non autorisé" }, { status: 401 })))).toBe(true);
  });
  it.each([409, 413, 422])("%i est un refus définitif, avec son motif", async (status) => {
    const e = await erreur(Response.json({ error: "Motif" }, { status }));
    expect(estRefusDefinitif(e)).toBe(true);
    expect(e.message).toContain("Motif");
  });
  it.each([408, 429, 500, 503])("%i se retente", async (status) => {
    expect(estRefusDefinitif(await erreur(Response.json({ error: "x" }, { status })))).toBe(false);
  });
  it("413 en HTML (plateforme) est définitif, 502 en HTML non", async () => {
    expect(estRefusDefinitif(await erreur(html(413)))).toBe(true);
    expect(estRefusDefinitif(await erreur(html(502)))).toBe(false);
  });
});

it("prévient avant que l'appareil soit plein", () => {
  const Mo = 1048576;
  expect(estPresquePlein(100 * Mo, 10_000 * Mo)).toBe(false);
  expect(estPresquePlein(9_500 * Mo, 10_000 * Mo)).toBe(true);
  expect(estPresquePlein(0, 100 * Mo)).toBe(true);
  expect(estPresquePlein(0, 0)).toBe(false);
});
