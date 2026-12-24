// Lignes lues par l'OCR → HTML propre pour une tuile « note ». PUR.
//
// Le moteur rend des lignes PHYSIQUES (coupées à la largeur du panneau). On en
// refait des lignes logiques, puis des paragraphes et des titres, en s'aidant de
// la géométrie : une ligne n'a été coupée que si le mot suivant ne tenait pas.
//
// Règle : rien de lu n'est perdu. Ce qui n'entre pas dans un champ de cartel
// reste dans le corps du texte ; l'anglais d'un panneau bilingue passe après le
// français, il n'est pas supprimé.
import { enteteAnglais, parseCartel, hasMediumKeyword, isLifeLine, dimRe, type CartelFields } from "@/lib/visits/cartelOcr";
import { DOUTE, montrerDoutes } from "./ocrNombres";
import type { LigneOcr } from "./ocrLignes";
import type { TexteExtrait } from "./types";

/** Limite serveur du HTML d'une note (docs/capture-visite.md). */
export const HTML_MAX = 20_000;

export interface TexteCompose extends TexteExtrait {
  /** Vrai si le panneau dépassait HTML_MAX : `brut` garde alors tout le texte. */
  tronque: boolean;
}

const echapper = (s: string) => montrerDoutes(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cle = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const compterMots = (s: string) => (s.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
const mediane = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0;

/** Texte brut → lignes, avec une géométrie déduite du nombre de caractères. */
export function lignesDepuisTexte(brut: string): LigneOcr[] {
  const out: LigneOcr[] = [];
  let y = 0;
  for (const l of brut.split("\n")) {
    const texte = l.trim();
    if (texte) out.push({ texte, confiance: 90, corps: 20, colonne: 0, x0: 0, x1: texte.length * 10, y0: y, y1: y + 20 });
    y += texte ? 26 : 20;
  }
  return out;
}

// ── Confusions typiques du moteur ───────────────────────────────────────────

/**
 * Corrige des confusions qui ne peuvent pas être du français. Les modèles
 * fra+eng ignorent le « ó » : « Miró » sort « Mirô », « Miré6 » ou « Miro » ; si
 * le même nom apparaît aussi accentué, on aligne ses variantes sur lui.
 */
export function corrigerLecture(lignes: LigneOcr[]): LigneOcr[] {
  const un = (t: string) => t
    .replace(/(?<!\p{L})(\p{Lu}\p{Ll}{2,}?)[éôo]?6ô?(?![\p{L}\p{N}])/gu, "$1ó")
    .replace(/(?<!\p{L})(\p{Lu}\p{Ll}{2,})ô(?!\p{L})/gu, (m, a: string) => (/^all$/i.test(a) ? m : `${a}ó`))
    .replace(/(?<!\p{L})ll(?=\s+\p{Ll})/gu, "Il")
    .replace(/(?<!\p{L})EN(?=\s+TH(?:E|IS|ESE)(?!\p{L}))/gu, "IN")
    .replace(/(?<![\p{L}\p{N}])([xvi]{1,5})[“”"°*'’e]?(\s+si[èe]cle)/gu, (_, n: string, s: string) => `${n.toUpperCase()}e${s}`)
    .replace(/(?<!\p{L})([bB]r|[gGcC]o|[aA]o|[sS])ü(?=[lrt])/gu, "$1û")
    .replace(/(?<!\p{L})ün(?=e?(?!\p{L}))/gu, "un")
    .replace(/(?<![\p{L}\p{N}])1(?=ll\p{Ll})/gu, "i")
    .replace(/(?<!\p{L})(en|de|vers|à|et)(?=(?:1\d|20)\d\d(?!\d))/gu, "$1 ")
    .replace(/(\p{Ll}{2}),(?=\p{L}{2})/gu, "$1, ")
    .replace(/([Jj]usqu['’])a(?=\s)/g, "$1à")
    .replace(/((?:De|de) (?:gauche|droite)) a (?=droite|gauche)/g, "$1 à ")
    // « 92/1 cm », « 34 3cm », « 41,30m » : la virgule et le « c » se perdent.
    .replace(/(\d[\d.,/ ]*[x×X]\s*)(\d{1,3})\/(\d{1,2})(?=\s*(?:[x×X]|cm|mm))/g, "$1$2,$3")
    .replace(/([x×X]\s*\d{1,3}) (\d)\s?(cm|mm)\b/g, "$1,$2 $3")
    .replace(/(\d[.,]\d\s*[x×X]\s*\d{1,3}[.,]\d)0m\b/g, "$1 cm");
  const res = lignes.map((l) => ({ ...l, texte: un(l.texte) }));

  // Titre en capitales très serrées : « LAPEINTURE » quand le texte parle de
  // peinture se redécoupe sans risque.
  const lexique = new Set(res.flatMap((l) => cle(l.texte).match(/\p{L}{5,}/gu) ?? []));
  for (const l of res) {
    l.texte = l.texte.replace(/(?<!\p{L})(LA|LE|LES|DES|DE|DU|UN|UNE)(\p{Lu}{5,})(?!\p{L})/gu, (m, a: string, b: string) => (lexique.has(cle(b)) ? `${a} ${b}` : m));
  }

  const RE_NOM = /\p{Lu}[\p{L}]{3,}/gu;
  const formes = new Map<string, Map<string, number>>();
  for (const l of res) {
    for (const m of l.texte.match(RE_NOM) ?? []) {
      const f = m.toLowerCase(), k = cle(m);
      if (f === k) continue;
      const v = formes.get(k) ?? new Map<string, number>();
      v.set(f, (v.get(f) ?? 0) + 1);
      formes.set(k, v);
    }
  }
  return retablirAccents(res.map((l) => ({
    ...l,
    texte: l.texte.replace(RE_NOM, (m) => {
      const bas = m.toLowerCase();
      if (bas !== cle(m)) return m;
      const mieux = [...(formes.get(bas) ?? [])].sort((a, b) => b[1] - a[1])[0];
      if (!mieux) return m;
      return [...mieux[0]].map((c, i) => (m[i] === m[i].toUpperCase() ? c.toUpperCase() : c)).join("");
    }),
  })));
}

// Mots qui n'existent en français QU'AVEC leurs accents : les rétablir ne prend
// aucun risque. Pas de mot à double lecture (« élève/élevé », « côte/coté »).
const ACCENTUES = new Map(`année même être très après déjà série élément étape époque état étude était étaient école
  première dernière manière matière lumière caractère siècle modèle thème système problème poème célèbre mystère critère
  expérience création créatif réalité réalisme réminiscence référence répétition réflexion révolution représentation
  événement numéro période mémoire société liberté vérité beauté qualité variété diversité théâtre château fenêtre
  forêt intérêt tête rêve rôle contrôle grâce hôtel décor décennie détail désert médium matériau matériaux récit céramique
  géométrique poétique esthétique méthode phénomène ébauche éclat écriture énergie équilibre espèce étrange étoile`
  .split(/\s+/).flatMap((m) => [[cle(m), m], [`${cle(m)}s`, `${m}s`]] as const));

/**
 * Le moteur perd des accents, d'autant plus que la photo a été recompressée. On
 * ne les rend qu'aux mots en minuscules d'un passage français : ni aux noms
 * propres, ni aux capitales, ni à l'anglais (« elements », « experience »).
 */
function retablirAccents(lignes: LigneOcr[]): LigneOcr[] {
  return lignes.map((l, i) => {
    const autour = lignes.slice(Math.max(0, i - 1), i + 2).map((v) => v.texte).join(" ");
    if (langueDe(l.texte) === "en" || langueDe(autour) !== "fr") return l;
    const texte = l.texte.replace(/(?<![\p{L}-])\p{Ll}{4,}(?![\p{L}-])/gu, (m) => {
      const sans = cle(m);
      const sur = ACCENTUES.get(sans);
      // Accent absent, ou d'une autre sorte (« mème ») ; un accent de PLUS est un
      // autre mot (« modelé », « référencé »).
      if (sur) return [...m.normalize("NFC")].some((c, j) => cle(c) !== c && cle(sur[j]) === sur[j]) ? m : sur;
      if (/^pr[eéè]ts?$/.test(m)) return m.replace(/[eéè]/, "ê");
      return m.replace(/(?<=\p{L}{2}[^e\P{L}])ee(?=s?$)/u, "ée");
    });
    return texte === l.texte ? l : { ...l, texte };
  });
}

// ── Lignes physiques → segments logiques ────────────────────────────────────

interface Segment {
  texte: string;
  corps: number;
  /** Nombre de lignes physiques recollées. */
  lignes: number;
  /** Blanc net (ou alinéa) avant : nouveau paragraphe. */
  saut: boolean;
}

// Traits d'union à garder quand le mot est coupé juste après.
const AVANT_TRAIT = /(?:^|[\s'’(«-])(?:peut|au|par|ci|là|celui|celle|ceux|celles|lui|elle|eux|nous|vous|moi|toi|soi|vis|vis-à|avant|après|arrière|sous|demi|semi|mi|non|quasi|chef|chefs|grand|grands|petit|petits|beaux|haut|bas|nouveau|quelques|dix|vingt|trente|quarante|cinquante|soixante|quatre|cent|néo|anti|c'est|self|well|so)-$/iu;
const APRES_TRAIT = /^(?:être|dessus|dessous|delà|devant|même|mêmes|ci|là|il|elle|on|ils|elles|je|tu|nous|vous|moi|toi|lui|leur|le|la|les|y|en|t-\p{L}+|vis|uns|unes|gardes?|garde|plans?|guerre)(?![\p{L}])/iu;

/** Recolle deux morceaux d'une même phrase, mot coupé compris. */
export function recoller(a: string, b: string): string {
  if (!/\p{L}-$/u.test(a)) return `${a} ${b}`;
  // Majuscule ou chiffre après la coupure : nom composé (« Català-Roca »).
  if (!/^\p{Ll}/u.test(b)) return a + b;
  if (APRES_TRAIT.test(b) && (AVANT_TRAIT.test(a) || /^(?:t-|il|elle|on|ils|elles|je|tu|nous|vous|même)/iu.test(b))) return a + b;
  if (AVANT_TRAIT.test(a) && /^(?:garde|guerre|plan|cents?|siècles?|vingts?|deux|trois|quatre|cinq|six|sept|huit|neuf|arts)/iu.test(b)) return a + b;
  // « image-making », « text-based » : l'anglais garde le trait d'union.
  if (/^(?:making|makers?|based|century|scale|sized|like)(?!\p{L})/u.test(b)) return a + b;
  return a.slice(0, -1) + b;
}

// Une ligne qui s'arrête là n'a pas fini sa phrase, même si la suivante commence
// par une majuscule (« … Railroad in the » / « US – a secret network »).
const INACHEVEE = /(?:^|\s)(?:the|a|an|of|in|to|and|by|with|for|from|at|on|le|la|les|des|du|de|et|un|une|en|dans|par|pour|sur|au|aux)$/u;

function segmenter(lignes: LigneOcr[]): Segment[] {
  const out: Segment[] = [];
  const parColonne = new Map<number, LigneOcr[]>();
  for (const l of lignes) parColonne.set(l.colonne, [...(parColonne.get(l.colonne) ?? []), l]);
  let prec: LigneOcr | null = null;
  for (const col of parColonne.values()) {
    const corps = mediane(col.map((l) => l.corps));
    const semblables = col.filter((l) => l.corps < corps * 1.3 && l.corps > corps * 0.7);
    const pas: number[] = [];
    for (let i = 1; i < col.length; i++) {
      if (semblables.includes(col[i]) && semblables.includes(col[i - 1])) pas.push(col[i].y0 - col[i - 1].y0);
    }
    const interligne = pas.length >= 2 ? [...pas].sort((a, b) => a - b)[Math.floor(pas.length * 0.4)] : corps * 1.35;
    for (let i = 0; i < col.length; i++) {
      const l = col[i], p = i > 0 ? col[i - 1] : null;
      const s = out[out.length - 1];
      if (!p) {
        // Une phrase peut se poursuivre en haut de la colonne suivante.
        const suite = prec && s && s.lignes > 2 && s.corps < corps * 1.35 && s.corps > corps * 0.7
          && /^[\p{Ll}(«]/u.test(l.texte) && !/[.!?]["»”]?$/.test(prec.texte);
        if (suite) { s.texte = recoller(s.texte, l.texte); s.lignes++; } else out.push({ texte: l.texte, corps: l.corps, lignes: 1, saut: true });
        prec = l;
        continue;
      }
      const memeCorps = Math.max(l.corps, p.corps) < Math.min(l.corps, p.corps) * 1.35;
      const reference = Math.max(interligne, corps * 1.1) * Math.max(1, Math.min(l.corps, p.corps) / corps);
      const blanc = l.y0 - p.y0 > reference * 1.45;
      const suivante = col[i + 1];
      const retrait = l.x0 - p.x0 > l.corps * 0.7 && (!suivante || l.x0 - suivante.x0 > l.corps * 0.7)
        && /[.!?:»”)]$/.test(p.texte);
      // Bord droit local : la perspective et l'habillage le font varier.
      const voisines = col.slice(Math.max(0, i - 6), i + 6).filter((v) => v.corps < l.corps * 1.35 && v.corps > l.corps * 0.7);
      const droite = Math.max(...voisines.map((v) => v.x1));
      const largeur = droite - Math.min(...voisines.map((v) => v.x0));
      const prose = voisines.filter((v) => v.x1 > droite - largeur * 0.12 && v.texte.length > 28).length >= 3;
      const premier = l.texte.split(" ")[0];
      const largeurMot = (l.x1 - l.x0) * (premier.length + 1) / Math.max(1, l.texte.length);
      const tenait = droite - p.x1 > largeurMot + l.corps * 0.4;
      const coupe = /\p{L}-$/u.test(p.texte);
      // Minuscule après une phrase inachevée : c'est la suite, quelle que soit la place.
      const continu = coupe || (/^\p{Ll}/u.test(l.texte) && !/[.!?:]$/.test(p.texte)) || (prose && !tenait)
        || (l.texte.length > 1 && p.texte.length > 30 && (INACHEVEE.test(p.texte) || (p.texte.length > 60 && p.texte.endsWith(","))));
      if (s && !blanc && !retrait && memeCorps && continu) {
        s.texte = recoller(s.texte, l.texte); s.lignes++;
      } else out.push({ texte: l.texte, corps: l.corps, lignes: 1, saut: blanc || retrait || !memeCorps });
      prec = l;
    }
  }
  return out;
}

// ── Segments → blocs ────────────────────────────────────────────────────────

interface Bloc { type: "titre" | "p"; lignes: string[]; langue?: "fr" | "en"; corps?: number }

const estCapitales = (t: string) => {
  const l = t.match(/\p{L}/gu) ?? [];
  return l.length >= 4 && l.filter((c) => c === c.toUpperCase()).length > l.length * 0.9;
};

function blocsDe(segs: Segment[], corpsTexte: number): Bloc[] {
  const out: Bloc[] = [];
  let dernier: Segment | null = null;
  for (const s of segs) {
    const court = s.texte.length <= 110 && s.lignes <= 3;
    const titre = court && !/^[^\p{L}\p{N}]*\p{Ll}/u.test(s.texte) && !/[,;]$/.test(s.texte) && compterMots(s.texte) > 0
      && (s.corps > corpsTexte * 1.35 || (estCapitales(s.texte) && s.saut && s.texte.length <= 80));
    const b = out[out.length - 1];
    if (titre) {
      // Titre sur plusieurs lignes : même corps, à la suite.
      if (b?.type === "titre" && dernier && Math.abs(dernier.corps - s.corps) < s.corps * 0.3 && b.lignes.length < 3) b.lignes.push(s.texte);
      else {
        // Numéro de salle ou de section, en petit au-dessus du vrai titre.
        if (out.length === 1 && b.type === "titre" && b.lignes.length === 1 && s.corps > (b.corps ?? s.corps) * 1.4) b.type = "p";
        out.push({ type: "titre", lignes: [s.texte], corps: s.corps });
      }
    } else if (b?.type === "p" && !s.saut && dernier && dernier.lignes === 1 && s.lignes === 1 && dernier.texte.length < 90) {
      b.lignes.push(s.texte); // liste, adresse, légende : retours à la ligne conservés
    } else out.push({ type: "p", lignes: [s.texte] });
    dernier = s;
  }
  return out;
}

const MOTS_FR = new Set("le la les des du de une un et est dans qui que pour par sur avec son sa ses il elle au aux ce cette ces ne pas plus ou où à sont leur leurs dont mais comme entre après".split(" "));
const MOTS_EN = new Set("the of and in to is was his her with for that by from an on which are were this these their at it he she has had into who its between after whose".split(" "));

function langueDe(t: string): "fr" | "en" | undefined {
  let fr = 0, en = 0;
  for (const m of t.toLowerCase().match(/\p{L}+/gu) ?? []) { if (MOTS_FR.has(m)) fr++; if (MOTS_EN.has(m)) en++; }
  if (fr + en < 2) return undefined;
  return fr > en * 1.5 ? "fr" : en > fr * 1.5 ? "en" : undefined;
}

/** Français d'abord, anglais ensuite, séparés. Null si le texte n'est pas bilingue. */
function separerLangues(blocs: Bloc[]): [Bloc[], Bloc[]] | null {
  for (const b of blocs) b.langue = langueDe(b.lignes.join(" "));
  // Un titre suit la langue du paragraphe qu'il annonce ; une ligne isolée, celle d'avant.
  for (let i = blocs.length - 1; i >= 0; i--) {
    const b = blocs[i];
    if (b.type === "titre" && blocs[i + 1]?.langue) b.langue ??= blocs[i + 1].langue;
  }
  for (let i = 0; i < blocs.length; i++) blocs[i].langue ??= blocs[i - 1]?.langue ?? "fr";
  const mots = (l: "fr" | "en") => blocs.filter((b) => b.langue === l && b.type === "p").reduce((t, b) => t + compterMots(b.lignes.join(" ")), 0);
  if (mots("fr") < 12 || mots("en") < 12) return null;
  return [blocs.filter((b) => b.langue === "fr"), blocs.filter((b) => b.langue === "en")];
}

function rendre(blocs: Bloc[], niveau: { n: number }): string[] {
  return blocs.map((b) => {
    if (b.type === "titre") {
      const h = niveau.n++ === 0 ? "h2" : "h3";
      return `<${h}>${echapper(b.lignes.reduce(recoller))}</${h}>`;
    }
    return `<p>${b.lignes.map(echapper).join("<br>")}</p>`;
  });
}

/** Coupe en dernier recours, entre deux blocs, en le disant dans la note. */
function assembler(parties: string[]): { html: string; tronque: boolean } {
  const avis = "<p><em>[Texte trop long : la fin n’a pas été reprise, elle reste lisible sur la photo.]</em></p>";
  const total = parties.reduce((t, p) => t + p.length, 0);
  if (total < HTML_MAX) return { html: parties.join(""), tronque: false };
  const max = HTML_MAX - avis.length - 1;
  let html = "";
  for (const p of parties) {
    if (html.length + p.length <= max) { html += p; continue; }
    // Un seul paragraphe démesuré : on garde ses premières phrases.
    const place = max - html.length - 7;
    if (p.startsWith("<p>") && place > 400) {
      let t = p.slice(3, -4).slice(0, place);
      t = t.slice(0, Math.max(t.lastIndexOf(". ") + 1, t.lastIndexOf(" ")));
      html += `<p>${t.replace(/<[^>]*$/, "").replace(/&[a-z]*$/, "")}</p>`;
    }
    break;
  }
  return { html: html + avis, tronque: true };
}

// ── Cartel ──────────────────────────────────────────────────────────────────

const PLUSIEURS = /\b(?:de (?:gauche à droite|droite à gauche|haut en bas|bas en haut)|(?:from )?left to right|top to bottom|clockwise|dans le sens des aiguilles)\b/i;
const ANNEE_FIN = /,\s*(?:vers |v\. |c\. |ca\. |circa )?(?:1[0-9]{3}|20[0-9]{2})(?:\s*[-–—/]\s*\d{2,4})?\.?$/i;

function lireCartel(segs: Segment[], anglais: CartelFields | null): { champs: CartelFields; html: string[] } | null {
  const total = segs.reduce((t, s) => t + compterMots(s.texte), 0);
  const courtes = segs.filter((s) => s.texte.length <= 110 && s.lignes <= 2);
  const technique = courtes.some((s) => compterMots(s.texte) <= 14 && !/[.!?]$/.test(s.texte) && hasMediumKeyword(s.texte));
  const mesures = segs.some((s) => dimRe.test(s.texte));
  const vie = courtes.some((s) => isLifeLine(s.texte) || /\((?:1\d|20)\d\d\s*[-–—]\s*(?:1\d|20)\d\d\)$/.test(s.texte));
  const datee = courtes.some((s) => ANNEE_FIN.test(s.texte));
  const forme = (technique || mesures) ? total <= 260 : (vie || datee) && total <= 60;
  if (!forme || courtes.length < 2) return null;

  // Prose à part : ses « toile », « bois », « 1903 » tromperaient l'analyse.
  const entete = segs.filter((s) => courtes.includes(s) && !(s.lignes >= 2 && s.texte.length > 80) && !(/[.!?]$/.test(s.texte) && compterMots(s.texte) > 9));
  const champs = anglais ? { ...anglais } : parseCartel(entete.map((s) => s.texte).join("\n"));
  delete champs.notes;
  const oeuvres = entete.filter((s) => ANNEE_FIN.test(s.texte) && !isLifeLine(s.texte)).length;
  if (!anglais && (segs.some((s) => PLUSIEURS.test(s.texte)) || oeuvres >= 2)) {
    // Plusieurs œuvres décrites : aucun titre ne vaut pour toutes. On ne garde
    // que l'artiste, et la mise en page d'origine.
    const { artist } = parseCartel(entete.filter((s) => !PLUSIEURS.test(s.texte) && !ANNEE_FIN.test(s.texte)).map((s) => s.texte).join("\n"));
    return { champs: artist ? { artist } : {}, html: [] };
  }
  if (!champs.artworkTitle && !champs.artist) return null;

  // On affiche les LIGNES d'origine, pas les champs nettoyés : rien ne se perd.
  const pris = new Set<Segment>();
  const prendre = (test: (t: string) => boolean): string | undefined => {
    const s = entete.find((e) => !pris.has(e) && test(e.texte));
    if (s) pris.add(s);
    return s?.texte;
  };
  const contient = (v?: string) => (t: string) => !!v && cle(t).includes(cle(v));
  const html: string[] = [];
  const titre = champs.artworkTitle && prendre(contient(champs.artworkTitle));
  const artiste = champs.artist && prendre(contient(champs.artist));
  const dates = artiste && !/\d{4}/.test(artiste) ? prendre(isLifeLine) : undefined;
  const annee = champs.dateText && !titre?.includes(champs.dateText) ? prendre(contient(champs.dateText)) : undefined;
  const support = champs.medium && prendre(contient(champs.medium));
  const taille = champs.dimensions && !support?.includes(champs.dimensions) ? prendre(contient(champs.dimensions)) : undefined;
  html.push(`<h3>${echapper(titre ?? artiste ?? "")}</h3>`);
  const vies = dates && (/^\(/.test(dates) ? ` ${dates}` : ` (${dates})`);
  const l2 = [titre && artiste ? `<strong>${echapper(artiste)}</strong>${echapper(vies ?? "")}` : dates && echapper(dates), annee && echapper(annee)].filter(Boolean);
  if (l2.length) html.push(`<p>${l2.join(", ")}</p>`);
  const l3 = [support, taille].filter((v): v is string => !!v).map(echapper);
  if (l3.length) html.push(`<p>${l3.join(" · ")}</p>`);
  const reste = segs.filter((s) => !pris.has(s));
  // Ce qui reste n'a plus ses voisines : les corps y sont homogénéisés pour
  // qu'une simple mention ne devienne pas un titre.
  const corps = mediane(reste.map((s) => s.corps));
  const notes = blocsDe(reste.map((s) => ({ ...s, corps })), corps);
  const langues = separerLangues(notes);
  html.push(...rendreNotes(langues ? [...langues[0], ...langues[1]] : notes));
  const notesTexte = reste.map((s) => s.texte).join("\n");
  if (notesTexte) champs.notes = notesTexte;
  return { champs, html };
}

/**
 * Les champs légendent l'œuvre d'à côté, sans personne pour vérifier : une année
 * douteuse n'y entre pas. Dans les notes, elle reste, signalée.
 */
function sansDoutes(champs: CartelFields, lignes: LigneOcr[]): CartelFields {
  const douteux = new Set(lignes.flatMap((l) => l.texte.match(new RegExp(`(?<=${DOUTE})\\d{4}`, "g")) ?? []));
  if (!douteux.size) return champs;
  const annees = `(?:${[...douteux].join("|")})`;
  const out: CartelFields = { ...champs };
  if (out.dateText && new RegExp(annees).test(out.dateText)) delete out.dateText;
  for (const k of ["artworkTitle", "artist", "medium", "dimensions"] as const) {
    const v = out[k]?.replace(new RegExp(`[\\s,(]*${annees}\\)?`, "g"), "").replaceAll(DOUTE, "").trim();
    if (v) out[k] = v; else delete out[k];
  }
  if (out.notes) out.notes = montrerDoutes(out.notes);
  return out;
}

const rendreNotes = (blocs: Bloc[]) => rendre(blocs.map((b) => ({ ...b, type: "p" as const })), { n: 1 });

// ── Entrée ──────────────────────────────────────────────────────────────────

export function composerTexte(entree: LigneOcr[]): TexteCompose | null {
  const lignes = corrigerLecture(entree.filter((l) => l.texte.trim()));
  if (!lignes.length) return null;
  const brut = montrerDoutes(lignes.map((l) => l.texte).join("\n"));
  const poids = lignes.map((l) => l.texte.length);
  const confiance = lignes.reduce((t, l, i) => t + l.confiance * poids[i], 0) / poids.reduce((a, b) => a + b, 0) / 100;
  // En-tête d'un cartel britannique : ses lignes ne se replient pas comme de la
  // prose, le recollage confondrait titre, titre traduit et technique.
  const anglais = lignes.length < 40 ? enteteAnglais(lignes.map((l) => l.texte)) : null;
  const segs = anglais
    ? [...anglais.lignes.map((texte, i) => ({ texte, corps: lignes[Math.min(i, anglais.prises - 1)].corps, lignes: 1, saut: true })), ...segmenter(lignes.slice(anglais.prises))]
    : segmenter(lignes);

  const cartel = lireCartel(segs, anglais?.champs ?? null);
  if (cartel) cartel.champs = sansDoutes(cartel.champs, lignes);
  if (cartel?.html.length) {
    return { ...assembler(cartel.html), brut, genre: "cartel", champs: cartel.champs, confiance };
  }

  // Corps du texte courant : celui qui porte le plus de caractères.
  const parCorps = lignes.flatMap((l) => Array<number>(Math.ceil(l.texte.length / 8)).fill(l.corps));
  const blocs = blocsDe(segs, mediane(parCorps));
  const langues = separerLangues(blocs);
  const parties = langues
    ? [...rendre(langues[0], { n: 0 }), "<hr>", ...rendre(langues[1], { n: 1 })]
    : rendre(blocs, { n: 0 });
  return {
    ...assembler(parties), brut, confiance,
    ...(cartel ? { genre: "cartel" as const, champs: cartel.champs } : { genre: "panneau" as const }),
  };
}
