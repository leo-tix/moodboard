// Installation du service worker sur un réseau qui lâche.
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const source = readFileSync(path.resolve(__dirname, "../../public/sw.js"), "utf8");
const COURANT = source.match(/const CACHE = '([^']+)'/)![1];
const O = "https://app.test";
const COQUILLE = `<link href="/_next/a.css"><script src="/_next/b.js"></script>`;

function monter(reseau: (chemin: string) => Response | null) {
  const boites = new Map<string, Map<string, string>>([["mb-v1", new Map([[`${O}/hors-ligne`, "ancienne coquille"]])]]);
  const adresse = (r: string | { url: string }) => new URL(typeof r === "string" ? r : r.url, O).href;
  const fetch = async (r: string | { url: string }) => {
    const res = reseau(new URL(adresse(r)).pathname);
    if (!res) throw new TypeError("réseau");
    return res;
  };
  const ouvrir = (n: string) => {
    if (!boites.has(n)) boites.set(n, new Map());
    const m = boites.get(n)!;
    return {
      match: async (r: string) => (m.has(adresse(r)) ? new Response(m.get(adresse(r))) : undefined),
      put: async (r: string, v: Response) => { m.set(adresse(r), await v.text()); },
      add: async (r: string) => { m.set(adresse(r), await (await fetch(r)).text()); },
      keys: async () => [...m.keys()].map((url) => ({ url })),
      delete: async (r: { url: string }) => m.delete(adresse(r)),
    };
  };
  const caches = {
    open: async (n: string) => ouvrir(n), keys: async () => [...boites.keys()], delete: async (n: string) => boites.delete(n),
    match: async (r: string) => { for (const m of boites.values()) if (m.has(adresse(r))) return new Response(m.get(adresse(r))); },
  };
  const ecouteurs: Record<string, (e: unknown) => void> = {};
  const self = { addEventListener: (t: string, f: (e: unknown) => void) => { ecouteurs[t] = f; }, location: new URL(O), skipWaiting: () => {} };
  vm.runInNewContext(source, { self, caches, fetch, location: new URL(O), clients: { claim: async () => {} }, URL, Response, WebAssembly, Uint8Array, setTimeout, clearTimeout, Promise, console });
  const lancer = async (type: string, plus: object = {}) => {
    const attentes: Promise<unknown>[] = [];
    let repondu = false;
    ecouteurs[type]({ ...plus, waitUntil: (p: Promise<unknown>) => attentes.push(p), respondWith: () => { repondu = true; } });
    await Promise.all(attentes);
    return repondu;
  };
  return { boites, lancer };
}

describe("mise à jour du service worker", () => {
  it.each([
    ["coupé d'emblée", () => null],
    ["coupé au milieu", (c: string) => (c === "/hors-ligne" ? new Response(COQUILLE) : c === "/_next/a.css" ? new Response("css") : null)],
  ])("réseau %s : l'ancienne coquille reste", async (_, reseau) => {
    const s = monter(reseau);
    await s.lancer("install"); await s.lancer("activate");
    expect(s.boites.get("mb-v1")?.get(`${O}/hors-ligne`)).toBe("ancienne coquille");
    expect(s.boites.get(COURANT)?.has(`${O}/hors-ligne`)).toBe(false);
  });
  it("coquille chargée : l'ancien cache est jeté", async () => {
    const s = monter((c) => new Response(c === "/hors-ligne" ? COQUILLE : c));
    await s.lancer("install"); await s.lancer("activate");
    expect([...s.boites.keys()]).toEqual([COURANT]);
  });
  it("ne garde pas les sondes du réseau", async () => {
    const s = monter(() => new Response("{}"));
    const demander = (url: string) => s.lancer("fetch", { request: { url: O + url, method: "GET", mode: "cors", headers: new Headers() } });
    expect(await demander("/manifest.json?ping=1")).toBe(false);
    expect(await demander("/manifest.json")).toBe(true);
  });
});
