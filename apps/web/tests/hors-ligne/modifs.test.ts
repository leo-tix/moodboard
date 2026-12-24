import { describe, expect, it } from "vitest";
import type { BentoTile } from "@/lib/visits/bentoTypes";
import { appliquerModifs, DISPOSITION, type Modif } from "@/lib/offline/modifs";

const note = (id: string, content = "", prisLe?: number): BentoTile =>
  ({ type: "note", id, w: 1, h: 1, prisLe, content: { type: "note", id, content } });
const sep = (id: string): BentoTile => ({ type: "separator", id, w: 2, h: 1, content: { type: "separator", id, label: "S" } });
const modif = (cible: string, x: Partial<Modif>): Modif =>
  ({ cle: `v|${cible}`, visitId: "v", cible, url: "", methode: "PATCH", rev: "1", majLe: 0, ...x });
const ids = (l: BentoTile[]) => l.map((t) => t.id).join("");

describe("ce que le serveur ne sait pas encore", () => {
  it("remet le texte corrigé hors ligne", () => {
    const [t] = appliquerModifs([note("a", "vieux")], [modif("note-a", { corps: { content: "neuf" } })]);
    expect(t.content).toMatchObject({ content: "neuf" });
  });
  it("ne fait pas revenir une tuile supprimée", () => {
    expect(ids(appliquerModifs([note("a"), note("b")], [modif("note-a", { methode: "DELETE" })]))).toBe("b");
  });
  it("applique la disposition, garde les captures arrivées depuis et les séparateurs créés ici", () => {
    const layout = [{ type: "note", id: "b", w: 2, h: 1, prisLe: 20 }, { type: "separator", id: "s", w: 2, h: 1, label: "Salle 2" }, { type: "note", id: "a", w: 1, h: 1 }];
    const r = appliquerModifs([note("a"), note("b", "", 20), note("n", "", 10), sep("vieux")], [modif(DISPOSITION, { corps: { layout } })]);
    expect(ids(r)).toBe("nbsa");
    expect(r[1].w).toBe(2);
    expect(r[2].content).toMatchObject({ label: "Salle 2" });
  });
  it("sans modification, ne change rien", () => {
    const l = [note("a"), sep("s"), note("b")];
    expect(appliquerModifs(l, [])).toEqual(l);
  });
});
