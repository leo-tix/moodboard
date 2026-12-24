import { describe, expect, it } from "vitest";
import type { JournalTile } from "@/lib/visits/bentoSpans";
import { fusionnerDisposition, insererParPrise } from "@/lib/visits/placerTuile";

const t = (id: string, prisLe?: number, type: JournalTile["type"] = "image"): JournalTile => ({ type, id, w: 1, h: 1, ...(prisLe ? { prisLe } : {}) });
const ids = (l: JournalTile[]) => l.map((x) => x.id).join("");
const oui = () => true;

describe("insererParPrise", () => {
  it("range à l'heure de la prise, quel que soit l'ordre d'arrivée", () => {
    const l = [t("c", 3), t("a", 1), t("d", 4), t("b", 2)].reduce<JournalTile[]>(insererParPrise, []);
    expect(ids(l)).toBe("abcd");
  });
  it("va à la fin sans tuile postérieure, et ignore celles sans prisLe", () => {
    expect(ids(insererParPrise([t("a", 1), t("x"), t("y")], t("b", 2)))).toBe("axyb");
    expect(ids(insererParPrise([t("x"), t("c", 3), t("y")], t("b", 2)))).toBe("xbcy");
  });
  it("ne touche pas une tuile déjà là", () => {
    const l = [t("b", 2), t("a", 1)];
    expect(insererParPrise(l, t("a", 1))).toBe(l);
  });
});

describe("fusionnerDisposition", () => {
  const base = [t("a", 1), t("b", 2), t("c", 3)];
  it("réinsère ce que le client ne connaissait pas, en gardant SON ordre", () => {
    expect(ids(fusionnerDisposition([t("c"), t("a")], base, oui))).toBe("bca");
    expect(ids(fusionnerDisposition([t("a"), t("c")], base, oui))).toBe("abc");
  });
  it("rend prisLe et cartel perdus par un client ancien", () => {
    const l = fusionnerDisposition([t("a", undefined, "note")], [{ ...t("a", 1, "note"), cartel: { titre: "T" } }], oui);
    expect(l).toEqual([{ ...t("a", 1, "note"), cartel: { titre: "T" } }]);
  });
  it("ne ressuscite pas un contenu supprimé, ni une tuile sans prisLe", () => {
    expect(ids(fusionnerDisposition([t("a")], base, (x) => x.id !== "b"))).toBe("ac");
    expect(ids(fusionnerDisposition([t("a")], [t("a"), t("z")], oui))).toBe("a");
  });
  it("remplace en place une capture convertie entre-temps", () => {
    const l = fusionnerDisposition([t("b"), t("a")], [t("a", 1), t("b", 2, "note")], oui);
    expect(l.map((x) => `${x.type}${x.id}`)).toEqual(["noteb", "imagea"]);
  });
});
