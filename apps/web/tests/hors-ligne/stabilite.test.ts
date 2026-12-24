import { afterEach, describe, expect, it, vi } from "vitest";
import { estA, estPagePrivee, remplace } from "@/lib/offline/compte";
import { estQuotaDepasse, fetchAvecDelai, verifierPoids } from "@/lib/offline/http";
import { sansTrou } from "@/lib/offline/memos";
import { appliquerModifs, DISPOSITION, fondreCorps, type Modif } from "@/lib/offline/modifs";
import { Report } from "@/lib/offline/place";
import type { BentoTile } from "@/lib/visits/bentoTypes";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("délai des requêtes", () => {
  const corps = (envoyer: (c: ReadableStreamDefaultController<Uint8Array>) => void) => (_: string, init: RequestInit) =>
    Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start(c) { init.signal!.addEventListener("abort", () => c.error(init.signal!.reason)); envoyer(c); },
    }), { headers: { "content-type": "application/json" } }));
  const octets = (t: string) => new TextEncoder().encode(t);

  it("coupe un corps figé après les en-têtes", async () => {
    vi.stubGlobal("fetch", corps((c) => c.enqueue(octets("{"))));
    await expect(fetchAvecDelai("/x", {}, 40)).rejects.toMatchObject({ name: "TimeoutError" });
  });
  it("laisse finir un corps lent mais qui avance", async () => {
    vi.stubGlobal("fetch", corps((c) => {
      ["{\"a\"", ":", "1", "}"].forEach((t, i) => setTimeout(() => c.enqueue(octets(t)), 30 * (i + 1)));
      setTimeout(() => c.close(), 150);
    }));
    const r = await fetchAvecDelai("/x", {}, 80);
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(await r.json()).toEqual({ a: 1 });
  });
  it("garde l'adresse finale d'une réponse redirigée, et accepte un 204", async () => {
    const r = new Response(null, { status: 204 });
    Object.defineProperties(r, { url: { value: "https://x/login" }, redirected: { value: true } });
    vi.stubGlobal("fetch", async () => r);
    expect(await fetchAvecDelai("/x")).toMatchObject({ status: 204, url: "https://x/login", redirected: true });
  });
});

it("reconnaît un appareil plein, Safari compris, et refuse un fichier trop lourd", () => {
  expect(estQuotaDepasse(new DOMException("", "QuotaExceededError"))).toBe(true);
  expect(estQuotaDepasse(new DOMException("Not enough disk space", "UnknownError"))).toBe(true);
  expect(estQuotaDepasse(new DOMException("", "UnknownError"))).toBe(false);
  expect(estQuotaDepasse(null)).toBe(false);
  expect(() => verifierPoids(new Blob(["abc"]), 3)).not.toThrow();
  expect(() => verifierPoids(new Blob(["abcd"]), 3)).toThrow(/trop lourd/);
});

it("rejoue les écritures refusées jusqu'à ce que l'une passe", () => {
  const r = new Report<{ n: number }>();
  r.retenir("a", (x) => { x.n += 1; });
  r.retenir("a", (x) => { x.n += 1; });
  expect(r.appliquer("a", { n: 0 }).n).toBe(2);
  expect(r.appliquer("b", { n: 0 }).n).toBe(0);
  r.solder("a");
  expect(r.appliquer("a", { n: 0 }).n).toBe(0);
});

describe("compte de l'appareil", () => {
  it("ne montre ni n'envoie ce qui est à un autre", () => {
    expect(estA({ proprietaire: "A" }, "A")).toBe(true);
    expect(estA({ proprietaire: "A" }, "B")).toBe(false);
    expect(estA({ proprietaire: "A" }, null)).toBe(false);
    expect(estA({}, "B")).toBe(true); // d'avant la règle : au premier connecté
  });
  it("une vieille page en cache ne ramène pas le compte d'avant", () => {
    expect(remplace(null, "A", 1)).toBe(true);
    expect(remplace({ id: "B", vu: 10 }, "A", 5)).toBe(false);
    expect(remplace({ id: "B", vu: 10 }, "A", 12)).toBe(true);
    expect(remplace({ id: "A", vu: 10, sorti: true }, "A", 5)).toBe(false);
    expect(remplace({ id: "A", vu: 10 }, "A", 5)).toBe(true);
  });
  it("distingue une page privée de la coquille", () => {
    for (const p of ["/visites/v1", "/library", "/_next/image"]) expect(estPagePrivee(p)).toBe(true);
    for (const p of ["/", "/hors-ligne", "/__coquille-manifeste", "/_next/static/a.js", "/manifest.json", "/icon.svg", "/login"]) expect(estPagePrivee(p)).toBe(false);
  });
});

it("un mémo repris s'arrête au premier trou", () => {
  const n = (...l: number[]) => l.map((x) => ({ n: x }));
  expect(sansTrou(n(2, 0, 1))).toEqual(n(0, 1, 2));
  expect(sansTrou(n(0, 1, 3))).toEqual(n(0, 1));
  expect(sansTrou(n(1, 2))).toEqual([]); // sans en-tête, illisible
});

describe("intertitres", () => {
  const sep = (id: string): BentoTile => ({ type: "separator", id, w: 2, h: 1, label: id, content: { type: "separator", id, label: id } });
  const note = (id: string): BentoTile => ({ type: "note", id, w: 2, h: 1, content: { type: "note", id, content: "" } });
  const dispo = (layout: BentoTile[], separateursConnus?: string[]) =>
    [{ cle: "v|d", visitId: "v", cible: DISPOSITION, url: "", methode: "PATCH", rev: "", majLe: 0, corps: { layout, ...(separateursConnus ? { separateursConnus } : {}) } }] as Modif[];
  const ids = (t: BentoTile[]) => t.map((x) => x.id);

  it("cumule ceux qu'on a connus, et envoie une liste vide s'il n'y en a pas", () => {
    expect(fondreCorps({ layout: 1, separateursConnus: ["a"] }, { layout: 2, separateursConnus: ["b", "a"] }))
      .toEqual({ layout: 2, separateursConnus: ["a", "b"] });
    expect(fondreCorps(undefined, { separateursConnus: [] })).toEqual({ separateursConnus: [] });
    expect((fondreCorps({ separateursConnus: Array.from({ length: 999 }, (_, i) => `x${i}`) }, { separateursConnus: ["a", "b", "c"] }).separateursConnus as string[])).toHaveLength(1000);
  });
  it("garde celui d'un autre appareil, à sa place ; oublie celui qu'on a supprimé", () => {
    const serveur = [note("1"), sep("ailleurs"), note("2"), sep("supprime")];
    expect(ids(appliquerModifs(serveur, dispo([note("2"), note("1")], ["supprime"])))).toEqual(["ailleurs", "2", "1"]);
    expect(ids(appliquerModifs(serveur, dispo([note("2"), note("1")])))).toEqual(["2", "1"]);
  });
});
