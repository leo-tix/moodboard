import { describe, expect, it } from "vitest";
import { fondreDisposition, insererParPrisLe, insererToutes } from "@/lib/offline/ordre";

const t = (id: string, prisLe?: number) => ({ id, prisLe });
const ids = (l: { id: string }[]) => l.map((x) => x.id).join("");
const cle = (x: { id: string }) => x.id;

describe("place d'une capture", () => {
  it("se range à l'heure de sa prise, quel que soit l'ordre d'arrivée", () => {
    expect(ids(insererToutes([], [t("c", 3), t("a", 1), t("b", 2)]))).toBe("abc");
  });
  it("garde l'ordre de mise en file à date égale", () => {
    expect(ids(insererToutes([], [t("a", 1), t("b", 1), t("c", 1)]))).toBe("abc");
  });
  it("ignore les tuiles sans date comme repères", () => {
    expect(ids(insererParPrisLe([t("x"), t("b", 5), t("y")], t("a", 3)))).toBe("xaby");
    expect(ids(insererParPrisLe([t("x"), t("y")], t("a", 3)))).toBe("xya");
  });
});

describe("fusion d'une visite hors ligne dans l'existante", () => {
  it("ne déplace rien de ce qui est déjà placé et respecte l'ordre de l'appareil", () => {
    expect(ids(fondreDisposition([t("x"), t("b", 2)], [t("b", 2), t("a", 9), t("c", 3)], cle))).toBe("xbac");
  });
  it("mêle deux visites du même jour à l'heure des prises, sans rien perdre", () => {
    const r = fondreDisposition([t("1", 10), t("3", 30), t("5", 50)], [t("2", 20), t("4", 40), t("6", 60)], cle);
    expect(ids(r)).toBe("123456");
  });
  it("rejouée, ne crée pas de doublon", () => {
    const une = fondreDisposition([], [t("a", 1), t("b", 2)], cle);
    expect(fondreDisposition(une, [t("a", 1), t("b", 2)], cle)).toEqual(une);
  });
});
