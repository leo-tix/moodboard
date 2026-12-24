import { describe, expect, it } from "vitest";
import { composerTexte, corrigerLecture, HTML_MAX, lignesDepuisTexte, recoller } from "@/lib/capture/texte";
import { parseCartel } from "@/lib/visits/cartelOcr";
import { sanitizeRichText } from "@/lib/security/sanitizeHtml";

const composer = (t: string) => composerTexte(lignesDepuisTexte(t))!;
const FR = `LE TEMPS DES ATELIERS
Installé à Paris depuis 1906, le peintre fréquente les ateliers de Mont-
martre et participe au renouvellement de la peinture avec les avant-
gardes. Il dit lui-même que ses voyages en Italie lui ont tout appris.
Son marchand expose ses toiles dans une galerie de la rive droite, où
elles choquent le public.

Une vue prise par Francesc Català-
Roca en 1969 montre les deux toiles posées contre le mur du fond de la
grande salle, comme le peintre les avait laissées.`;

describe("composerTexte", () => {
  it("recolle lignes et césures, garde les vrais traits d'union", () => {
    const { html, genre } = composer(FR);
    expect(genre).toBe("panneau");
    expect(html).toBe("<h2>LE TEMPS DES ATELIERS</h2>"
      + "<p>Installé à Paris depuis 1906, le peintre fréquente les ateliers de Montmartre et participe au renouvellement de la peinture avec les avant-gardes. Il dit lui-même que ses voyages en Italie lui ont tout appris. Son marchand expose ses toiles dans une galerie de la rive droite, où elles choquent le public.</p>"
      + "<p>Une vue prise par Francesc Català-Roca en 1969 montre les deux toiles posées contre le mur du fond de la grande salle, comme le peintre les avait laissées.</p>");
  });

  it.each([
    ["renou-", "vellement", "renouvellement"], ["Català-", "Roca", "Català-Roca"], ["avant-", "gardes", "avant-gardes"],
    ["lui-", "même", "lui-même"], ["peut-", "être", "peut-être"], ["pourrais-", "tu", "pourrais-tu"],
    ["au-", "delà", "au-delà"], ["par-", "ticipe", "participe"], ["sou-", "ligne", "souligne"], ["le", "mur", "le mur"],
  ])("%s + %s", (a, b, r) => expect(recoller(a, b)).toBe(r));

  it("échappe et reste dans les balises autorisées", () => {
    const { html } = composer("TITRE <script>alert(1)</script>\nUne ligne avec <img src=x onerror=alert(1)> & des « guillemets » et du texte.");
    expect(html).not.toMatch(/<script|<img/);
    expect(html).toContain("&lt;script&gt;");
    for (const t of [html, composer(FR).html]) expect(sanitizeRichText(t).replace(/"/g, "&quot;")).toBe(t.replace(/"/g, "&quot;"));
  });

  it("panneau bilingue : français d'abord, anglais conservé à part", () => {
    const { html } = composer("THE STUDIO YEARS\nHe moved to Paris in 1906 and worked in the studios of Montmartre, where\nhe met the painters who were to change his life and his art for ever.\n\n"
      + "LES ANNÉES D'ATELIER\nIl s'installe à Paris en 1906 et travaille dans les ateliers de Montmartre, où\nil rencontre les peintres qui vont changer sa vie et son art pour toujours.");
    const [fr, en] = html.split("<hr>");
    expect(fr).toMatch(/^<h2>LES ANNÉES D'ATELIER<\/h2><p>Il s'installe/);
    expect(en).toMatch(/^<h3>THE STUDIO YEARS<\/h3><p>He moved.*for ever\.<\/p>$/);
  });

  it("cartel : titre, artiste, technique · dimensions, reste conservé", () => {
    const r = composer("Vincent van Gogh\n(1853-1890)\nLa Nuit étoilée, 1889\nHuile sur toile\n73,7 × 92,1 cm\nMusée d’Orsay, Paris");
    expect(r.genre).toBe("cartel");
    expect(r.html).toBe("<h3>La Nuit étoilée, 1889</h3><p><strong>Vincent van Gogh</strong> (1853-1890)</p><p>Huile sur toile · 73,7 × 92,1 cm</p><p>Musée d’Orsay, Paris</p>");
  });

  it("cartel de plusieurs œuvres : pas de titre unique inventé", () => {
    const r = composer("PAUL KLEE\nDe gauche à droite :\nSans titre, 1924\nSans titre, 1923\n\nHuile sur toile\nCollection de l'artiste");
    expect(r.genre).toBe("cartel");
    expect(r.champs).toEqual({ artist: "PAUL KLEE" });
    for (const t of ["Sans titre, 1924", "Sans titre, 1923", "Huile sur toile", "Collection"]) expect(r.html).toContain(t);
  });

  it("tient sous la limite serveur, en le disant", () => {
    const long = composer(Array.from({ length: 900 }, (_, i) => `Phrase numéro ${i} du très long texte de ce panneau interminable.`).join("\n"));
    expect(long.tronque).toBe(true);
    expect(long.html.length).toBeLessThan(HTML_MAX);
    expect(long.html).toMatch(/\[Texte trop long.*\]<\/em><\/p>$/);
    expect(long.brut).toContain("Phrase numéro 899");
    expect(composer(FR).tronque).toBe(false);
  });

  it("corrige les confusions sans équivalent en français", () => {
    const c = (t: string) => corrigerLecture(lignesDepuisTexte(t)).map((l) => l.texte).join("\n");
    expect(c("JOAN MIRO\nJoan Mirô et Joan Mir6")).toBe("JOAN MIRÓ\nJoan Miró et Joan Miró");
    expect(c("au xx“ siècle, 73,7 x 92/1 cm")).toBe("au XXe siècle, 73,7 x 92,1 cm");
    expect(c("LAPEINTURE\nil quitte la peinture")).toBe("LA PEINTURE\nil quitte la peinture");
    expect(c("Le Pô, l'hôtel, 1926, ANTIBES")).toBe("Le Pô, l'hôtel, 1926, ANTIBES");
  });
});

describe("parseCartel", () => {
  it("ne prend pas la date d'une œuvre pour une vie", () => {
    expect(parseCartel("La Liseuse\n1865-1870\nJean-Baptiste Camille Corot\nParis, 1796 – Paris, 1875\nHuile sur carton"))
      .toMatchObject({ artworkTitle: "La Liseuse", artist: "Jean-Baptiste Camille Corot", dateText: "1865-1870", medium: "Huile sur carton" });
  });
  it("objet sans auteur", () => {
    const f = parseCartel("Masque Punu\nGabon, XIXe siècle\nBois, kaolin, pigments");
    expect(f).toMatchObject({ artworkTitle: "Masque Punu", dateText: "Gabon, XIXe siècle", medium: "Bois, kaolin, pigments" });
    expect(f.artist).toBeUndefined();
  });
});
