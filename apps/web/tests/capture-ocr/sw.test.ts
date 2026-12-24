// Service worker exécuté dans un bac à sable : faux caches, faux réseau.
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(path.resolve(__dirname, "../../public/sw.js"), "utf8");
const VERSION = source.match(/OCR_VERSION = '([^']+)'/)![1];
const COURANT = source.match(/const CACHE = '([^']+)'/)![1];
const O = "https://app.test";

function monter(reseau: (url: string) => Promise<Response>) {
  const boites = new Map<string, Map<string, Response>>();
  const url = (r: string | { url: string }) => new URL(typeof r === "string" ? r : r.url, O).href;
  const ouvrir = (n: string) => {
    if (!boites.has(n)) boites.set(n, new Map());
    const m = boites.get(n)!;
    return {
      match: async (r: string) => m.get(url(r))?.clone(),
      put: async (r: string, v: Response) => { m.set(url(r), v); },
      add: async (r: string) => { m.set(url(r), await reseau(url(r))); },
      keys: async () => [...m.keys()].map((u) => ({ url: u })),
      delete: async (r: string) => m.delete(url(r)),
    };
  };
  const caches = {
    open: async (n: string) => ouvrir(n), keys: async () => [...boites.keys()], delete: async (n: string) => boites.delete(n),
    match: async (r: string) => { for (const m of boites.values()) { const v = m.get(url(r)); if (v) return v.clone(); } },
  };
  const ecouteurs: Record<string, (e: unknown) => void> = {};
  const fetch = vi.fn((r: string | { url: string }) => reseau(url(r)));
  const self = { addEventListener: (t: string, f: (e: unknown) => void) => { ecouteurs[t] = f; }, location: new URL(O), skipWaiting: () => {} };
  vm.runInNewContext(source, { self, caches, fetch, location: new URL(O), clients: { claim: async () => {} }, URL, Response, WebAssembly, Uint8Array, setTimeout, clearTimeout, Promise, console });
  const evenement = async (type: string, plus: object) => {
    const attentes: Promise<unknown>[] = [];
    let reponse: Promise<Response> | undefined;
    ecouteurs[type]({ ...plus, waitUntil: (p: Promise<unknown>) => attentes.push(p), respondWith: (p: Promise<Response>) => { reponse = Promise.resolve(p); } });
    return { reponse, fini: () => Promise.all(attentes) };
  };
  const demander = (chemin: string, mode = "navigate", headers = {}) =>
    evenement("fetch", { request: { url: O + chemin, method: "GET", mode, headers: new Headers(headers) } });
  return { boites, ouvrir, fetch, evenement, demander };
}
const ok = (t: string) => new Response(t);
const coupe = () => Promise.reject(new TypeError("réseau"));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("sw.js", () => {
  it("hors ligne : une visite ouvre la coquille, une autre page son cache", async () => {
    const s = monter(coupe);
    const c = s.ouvrir(COURANT);
    await c.put("/hors-ligne", ok("coquille")); await c.put("/visites/v1", ok("périmée")); await c.put("/visites", ok("liste")); await c.put("/visites/carte", ok("carte"));
    const lire = async (p: string) => (await (await s.demander(p)).reponse!).text();
    expect(await lire("/visites/v1")).toBe("coquille");
    expect(await lire("/visites/v1?x=1")).toBe("coquille");
    expect(await lire("/visites")).toBe("liste");
    expect(await lire("/visites/carte")).toBe("carte");
    expect(await lire("/jamais-vue")).toBe("coquille");
  });

  it("réseau muet : repli après 6 s, la réponse tardive est quand même gardée", async () => {
    let repondre!: (r: Response) => void;
    const s = monter(() => new Promise((r) => { repondre = r; }));
    await s.ouvrir(COURANT).put("/hors-ligne", ok("coquille"));
    const { reponse, fini } = await s.demander("/library");
    let rendu = false; reponse!.then(() => { rendu = true; });
    await vi.advanceTimersByTimeAsync(5_500);
    expect(rendu).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(await (await reponse!).text()).toBe("coquille");
    repondre(ok("tardive"));
    await fini(); await vi.advanceTimersByTimeAsync(1);
    expect(await s.boites.get(COURANT)!.get(`${O}/library`)!.clone().text()).toBe("tardive");
  });

  it("changement de page RSC sans réseau : erreur, pour que Next navigue vraiment", async () => {
    const s = monter(coupe);
    const r = await (await s.demander("/visites/v1?_rsc=a", "cors", { RSC: "1" })).reponse!;
    expect(r.type).toBe("error");
  });

  it("ocr : une seule variante préchargée, cache d'abord, survit au changement de version", async () => {
    const s = monter(async (u) => ok(u));
    await s.ouvrir("mb-v1").put("/x", ok("x"));
    await s.ouvrir("mb-ocr-ancien").put("/y", ok("y"));
    await (await s.evenement("install", {})).fini(); // coquille en place : l'ancien cache peut partir
    await (await s.evenement("activate", {})).fini();
    expect([...s.boites.keys()]).toContain("mb-ocr-ancien"); // la nouvelle n'est pas encore là
    expect([...s.boites.keys()]).not.toContain("mb-v1");
    await (await s.evenement("message", { data: { type: "precache-ocr" } })).fini();
    const o = s.boites.get(`mb-ocr-${VERSION}`)!;
    expect(o.size).toBe(5);
    expect([...s.boites.keys()]).not.toContain("mb-ocr-ancien");
    s.fetch.mockClear();
    await (await s.demander(`/ocr/${VERSION}/fra.traineddata.gz`, "cors")).reponse;
    expect(s.fetch).not.toHaveBeenCalled();
    await (await s.evenement("activate", {})).fini();
    expect(s.boites.get(`mb-ocr-${VERSION}`)!.size).toBe(5);
  });

  it("ocr : ni redirection vers /login ni erreur ne sont gardées", async () => {
    const s = monter(async () => new Response("<html>", { headers: { "content-type": "text/html" } }));
    await (await s.demander(`/ocr/${VERSION}/worker.min.js`, "cors")).reponse;
    expect(s.boites.get(`mb-ocr-${VERSION}`)!.size).toBe(0);
  });
});
