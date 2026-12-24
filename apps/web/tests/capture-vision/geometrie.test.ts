import { describe, expect, it } from "vitest";
import { CADRE_PLEIN, cadreValide, dimensionsRedressees, rapportReel, redresserPixels } from "../../lib/capture/geometrie";
import { StabilisateurCadre } from "../../lib/capture/stabilisateur";
import type { Cadre, Point } from "../../lib/capture/types";
import { alea } from "./generateur";

const c = (...p: [number, number][]) => p.map(([x, y]) => ({ x, y })) as unknown as Cadre;

/** Projette un rectangle de rapport donné par une caméra à sténopé. */
function projeter(rapport: number, lacet: number, tangage: number, f: number, w: number, h: number): Cadre {
  const R = (x: number, y: number) => {
    const x1 = x * Math.cos(lacet), z1 = -x * Math.sin(lacet);
    return [x1, y * Math.cos(tangage) - z1 * Math.sin(tangage), y * Math.sin(tangage) + z1 * Math.cos(tangage)];
  };
  const a = Math.sqrt(rapport) / 2, b = 1 / (4 * a), z = 1.9;
  return [[-a, -b], [a, -b], [a, b], [-a, b]].map(([x, y]) => {
    const [X, Y, Z] = R(x, y), k = (f * Math.max(w, h)) / (Z + z);
    return { x: (X * k + w / 2) / w, y: (Y * k + h / 2) / h };
  }) as unknown as Cadre;
}

describe("cadreValide", () => {
  it("accepte l'image entière et un trapèze", () => {
    expect(cadreValide(CADRE_PLEIN)).toBe(true);
    expect(cadreValide(c([0.2, 0.25], [0.8, 0.2], [0.85, 0.8], [0.15, 0.75]))).toBe(true);
  });
  it.each([
    ["croisé", c([0.2, 0.2], [0.8, 0.8], [0.8, 0.2], [0.2, 0.8])],
    ["sens inverse", c([0.2, 0.2], [0.2, 0.8], [0.8, 0.8], [0.8, 0.2])],
    ["tourné d'un quart", c([0.8, 0.2], [0.8, 0.8], [0.2, 0.8], [0.2, 0.2])],
    ["concave", c([0.2, 0.2], [0.8, 0.2], [0.4, 0.4], [0.2, 0.8])],
    ["minuscule", c([0.5, 0.5], [0.53, 0.5], [0.53, 0.53], [0.5, 0.53])],
    ["triangle", c([0.2, 0.2], [0.8, 0.2], [0.8, 0.2], [0.2, 0.8])],
    ["hors image", c([-0.1, 0], [1, 0], [1, 1], [0, 1])],
    ["non fini", c([NaN, 0], [1, 0], [1, 1], [0, 1])],
  ])("refuse un cadre %s", (_n, q) => expect(cadreValide(q)).toBe(false));
});

describe("rapport réel", () => {
  it("retrouve le format malgré la perspective, coins imprécis compris", () => {
    const r = alea(5), erreurs: number[] = [];
    for (let i = 0; i < 400; i++) {
      const rapport = Math.exp((r() - 0.5) * 1.6), f = 0.65 + r() * 0.35;
      const [w, h] = r() < 0.5 ? [2400, 1800] : [1800, 2400];
      const q = projeter(rapport, (r() - 0.5) * 1.1, (r() - 0.5) * 0.8, f, w, h)
        .map((p) => ({ x: p.x + (r() - 0.5) * 0.004, y: p.y + (r() - 0.5) * 0.004 })) as unknown as Cadre;
      erreurs.push(Math.abs(Math.log(rapportReel(q, w, h) / rapport)));
    }
    erreurs.sort((a, b) => a - b);
    expect(erreurs[200]).toBeLessThan(0.02);
    expect(erreurs[380]).toBeLessThan(0.08);
  });
  it("sans perspective, suit la longueur des côtés", () => {
    expect(rapportReel(c([0.1, 0.1], [0.9, 0.1], [0.9, 0.5], [0.1, 0.5]), 1000, 1000)).toBeCloseTo(2, 2);
    expect(dimensionsRedressees(CADRE_PLEIN, 2400, 1800)).toEqual({ width: 2400, height: 1800 });
    expect(dimensionsRedressees(CADRE_PLEIN, 2400, 1800, 1200)).toEqual({ width: 1200, height: 900 });
  });
});

describe("redresserPixels", () => {
  const damier = (w: number, h: number, ch: 3 | 4) => {
    const data = new Uint8Array(w * h * ch);
    for (let i = 0; i < w * h; i++) { const v = (i % w) % 2 ? 255 : 0; for (let k = 0; k < ch; k++) data[i * ch + k] = k === 3 ? 255 : v; }
    return { data, width: w, height: h, channels: ch };
  };
  it("image entière sans réduction : identité exacte", () => {
    const s = damier(40, 30, 3), r = redresserPixels(s, CADRE_PLEIN);
    expect([r.width, r.height, r.channels]).toEqual([40, 30, 3]);
    expect(Array.from(r.data)).toEqual(Array.from(s.data));
  });
  it("réduit sans moirer", () => {
    const r = redresserPixels(damier(400, 300, 4), CADRE_PLEIN, { maxDim: 100 });
    for (let i = 0; i < r.data.length; i += 4) expect(Math.abs(r.data[i] - 128)).toBeLessThan(3);
  });
  it("remet les couleurs aux bons coins", () => {
    const w = 600, h = 450, data = new Uint8Array(w * h * 3), q = projeter(1.3, 0.4, -0.2, 0.8, w, h);
    const m = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const cote = (a: Point, b: Point, x: number, y: number) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    const haut = m(q[0], q[1]), bas = m(q[3], q[2]), g = m(q[0], q[3]), d = m(q[1], q[2]);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3, X = (x + 0.5) / w, Y = (y + 0.5) / h;
      if (q.some((p, k) => cote(p, q[(k + 1) % 4], X, Y) < 0)) { data[i + 2] = 255; continue; }
      if (cote(haut, bas, X, Y) > 0) data[i] = 200;
      if (cote(g, d, X, Y) > 0) data[i + 1] = 200;
    }
    const r = redresserPixels({ data, width: w, height: h, channels: 3 }, q);
    const px = (u: number, v: number) => Array.from(r.data.slice((Math.floor(v * r.height) * r.width + Math.floor(u * r.width)) * 3).slice(0, 3));
    expect(r.width / r.height).toBeCloseTo(1.3, 1);
    expect(px(0.1, 0.1)).toEqual([200, 0, 0]);
    expect(px(0.9, 0.1)[0]).not.toBe(px(0.1, 0.1)[0]);
    expect(px(0.1, 0.9)[1]).not.toBe(px(0.1, 0.1)[1]);
    // Aucun débordement de mur (bleu) à l'intérieur.
    for (const [u, v] of [[0.02, 0.02], [0.98, 0.02], [0.98, 0.98], [0.02, 0.98]]) expect(px(u, v)[2]).toBe(0);
  });
  it("tient le rythme du serveur à 2400×1800", () => {
    const s = damier(2400, 1800, 3), q = c([0.05, 0.08], [0.95, 0.03], [0.97, 0.95], [0.04, 0.92]);
    redresserPixels(s, q, { maxDim: 600 });
    const t = performance.now();
    redresserPixels(s, q);
    // Objectif 400 ms ; large marge pour une machine de CI chargée.
    expect(performance.now() - t).toBeLessThan(2500);
  });
});

describe("StabilisateurCadre", () => {
  const A = c([0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]);
  const B = c([0.4, 0.4], [0.9, 0.4], [0.9, 0.9], [0.4, 0.9]);
  const decale = (q: Cadre, d: number) => q.map((p) => ({ x: p.x + d, y: p.y })) as unknown as Cadre;
  it("n'affiche qu'après confirmation, jamais sur une détection isolée", () => {
    const s = new StabilisateurCadre();
    expect([s.ajouter(A), s.ajouter(A)]).toEqual([null, null]);
    expect(s.ajouter(A)).not.toBeNull();
    const t = new StabilisateurCadre();
    for (const q of [A, B, A, B, A, B, null, A]) expect(t.ajouter(q)).toBeNull();
  });
  it("lisse le tremblement", () => {
    const s = new StabilisateurCadre();
    for (let i = 0; i < 4; i++) s.ajouter(A);
    const x = s.ajouter(decale(A, 0.01))![0].x;
    expect(x).toBeGreaterThan(0.2);
    expect(x).toBeLessThan(0.206);
  });
  it("tolère quelques ratés puis s'efface, et change de cadre une fois confirmé", () => {
    const s = new StabilisateurCadre();
    for (let i = 0; i < 3; i++) s.ajouter(A);
    for (let i = 0; i < 4; i++) expect(s.ajouter(null)).not.toBeNull();
    expect(s.ajouter(null)).toBeNull();
    for (let i = 0; i < 3; i++) s.ajouter(A);
    s.ajouter(B); s.ajouter(B);
    expect(s.ajouter(B)![0].x).toBeCloseTo(0.4, 2);
  });
});
