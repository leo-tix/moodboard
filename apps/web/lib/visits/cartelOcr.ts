// OCR d'un cartel de musée → pré-remplissage des champs (Phase 4, 2026-07-18 ;
// parseur repensé 2026-07-19). La lecture elle-même est dans lib/capture/ocr.ts
// (moteur embarqué, hors ligne), importé dynamiquement.
// Tout est best-effort : en cas d'échec on retombe sur la saisie manuelle.
//
// Le découpage en champs gère les DEUX conventions de cartel :
//  · titre-d'abord : TITRE → (année) → Artiste (dates de vie) → technique → notes
//  · artiste-d'abord : Artiste → dates de vie → Titre, année → technique → dims
// et ignore le bruit (galerie, n° d'inventaire, provenance, édition, doublon EN).
// Validé sur 7 cartels réels (voir scratchpad cartelParse.test.mjs).

export interface CartelFields {
  artworkTitle?: string;
  artist?: string;
  dateText?: string;
  medium?: string;
  dimensions?: string;
  notes?: string;
}

const MEDIUM_KEYWORDS = [
  "huile", "toile", "bronze", "marbre", "aquarelle", "gouache", "encre",
  "fusain", "tempera", "acrylique", "gravure", "lithographie", "eau-forte",
  "photographie", "épreuve", "terre cuite", "plâtre", "bois", "pastel",
  "sanguine", "craie", "papier", "panneau", "cuivre", "argent",
  "céramique", "porcelaine", "faïence", "verre", "tapisserie", "estampe",
  "linogravure", "sérigraphie", "collage", "vélin", "marouflé",
  "oil on canvas", "oil on", "acrylic", "engraving", "etching", "print on",
  "oil paint", "on canvas", "on paper", "on board", "on wood", "on linen", "watercolour", "watercolor",
  "charcoal", "gelatin silver", "photogravure", "screenprint", "lithograph", "woodcut", "mixed media",
];

const NOISE_RES: RegExp[] = [
  /^galerie\b/i, /\bgallery\b/i, /&\s*co\.?/i,
  /^collection particuli/i, /^private collection/i, /^coll\.\s/i,
  /^don\b/i, /\bachat\b/i, /\bpurchase\b/i, /^mnbaq/i, /^mus[ée]e\b/i, /^museum\b/i,
  /^\(?\d{3,4}\.\d+\)?$/,          // inventaire (1934.148)
  /^[A-Z]{1,3}\s?\d{3,}[A-Z]?(?:[-–]\d+)?$/, // cote type W21839, T13750-8
  /^(?:presented|purchased|lent|bequeathed|accepted|acquired) (?:by|from|as|with|in|\d)/i,
  /estampe num[ée]rot/i, /numbered/i, /^[ée]dition\b/i,
];

const YEAR = "(?:1[0-9]{3}|20[0-9]{2})";
const DASH = "[-–—]";
export const dimRe = /\d+([.,]\d+)?\s*[x×]\s*\d+([.,]\d+)?(\s*[x×]\s*\d+([.,]\d+)?)?\s*(cm|mm|m)\b/i;
const lifeInline = new RegExp(`^(.+?)\\s*[(（]\\s*${YEAR}\\s*${DASH}\\s*${YEAR}\\s*[)）]\\s*$`);
const lifeStandalone = new RegExp(`^[(（]?\\s*${YEAR}\\s*${DASH}\\s*${YEAR}\\s*[)）]?$`);
const lifeWithPlaces = new RegExp(`${YEAR}\\D{0,40}${DASH}\\D{0,40}${YEAR}`);
const parenYear = new RegExp(`^[(（]\\s*(${YEAR}(?:\\s*${DASH}\\s*${YEAR})?)\\s*[)）]$`);
const standaloneYear = new RegExp(`^[(（]?\\s*(${YEAR})\\s*[)）]?$`);
const trailingYear = new RegExp(`[,]\\s*(${YEAR})\\s*$`);

const isNoise = (l: string) => NOISE_RES.some((re) => re.test(l.trim()));
// Une vie dure : « 1865-1870 » est la date d'une œuvre, pas celle d'un peintre.
const dureeDeVie = (l: string) => {
  const a = l.match(new RegExp(YEAR, "g"));
  return !!a && a.length >= 2 && Number(a[1]) - Number(a[0]) >= 15 && Number(a[1]) - Number(a[0]) <= 110;
};
export const isLifeLine = (l: string) => dureeDeVie(l)
  && (lifeStandalone.test(l.trim()) || (lifeWithPlaces.test(l) && l.length < 60 && !dimRe.test(l)));
// Dates d'œuvre écrites en toutes lettres : « Vers 1893 », « 1865-1870 », « XIXe siècle ».
const dateOeuvre = new RegExp(`^(?:(?:vers|v\\.|c\\.|ca\\.?|circa|avant|après|before|after)\\s*)?${YEAR}(?:\\s*${DASH}\\s*(?:${YEAR}|\\d{2}))?$`, "i");
const siecle = /\b[IVX]{1,5}(?:e|ème|er)?\s+si[èe]cle\b|\b\d{1,2}(?:th|st|nd|rd) century\b/i;

// Détection d'un mot-clé « technique » en respectant les frontières de mot
// (Unicode) — sinon « étoiles » contiendrait « toile ».
export function hasMediumKeyword(line: string): boolean {
  const low = line.toLowerCase();
  return MEDIUM_KEYWORDS.some((k) => {
    let from = 0;
    let idx: number;
    while ((idx = low.indexOf(k, from)) !== -1) {
      const before = low[idx - 1];
      const after = low[idx + k.length];
      const okB = before === undefined || !/\p{L}/u.test(before);
      const okA = after === undefined || !/\p{L}/u.test(after);
      if (okB && okA) return true;
      from = idx + 1;
    }
    return false;
  });
}

function looksLikeName(l: string): boolean {
  const s = l.trim();
  if (s.length > 40 || /\d/.test(s) || /[,;:"]/.test(s)) return false;
  if (hasMediumKeyword(s)) return false;
  return /^\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}?[\p{L}'’.-]+){1,3}$/u.test(s);
}

// Cartels bilingues (FR puis EN) : la 1re ligne (artiste) réapparaît → on coupe.
function dropBilingualDuplicate(lines: string[]): string[] {
  if (lines.length < 4) return lines;
  const first = lines[0].toLowerCase();
  for (let i = 2; i < lines.length; i++) {
    if (lines[i].toLowerCase() === first) return lines.slice(0, i);
  }
  return lines;
}

// Recolle les sauts de ligne d'HABILLAGE de l'OCR (Tesseract coupe le texte à
// la largeur du cartel photographié, pas aux phrases) en paragraphes fluides :
// un saut de ligne n'est conservé que si la ligne précédente se termine par
// une ponctuation de fin de phrase — sinon c'est une coupure de mise en page,
// pas une vraie coupure de sens (retour utilisateur 2026-10-16 : "le texte
// analysé contient des retours à la ligne qui n'ont pas lieu d'être").
function joinWrappedLines(lines: string[]): string {
  const SENTENCE_END = /[.!?:;»"”)]\s*$/;
  const out: string[] = [];
  for (const line of lines) {
    const prevIdx = out.length - 1;
    const prev = prevIdx >= 0 ? out[prevIdx] : null;
    if (prev !== null && !SENTENCE_END.test(prev)) {
      // Mot coupé en fin de ligne par la mise en page (ex. "céra-" / "mique")
      // → recoller sans espace plutôt qu'avec.
      out[prevIdx] = /\p{L}-$/u.test(prev) ? prev.slice(0, -1) + line : prev + " " + line;
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}

const nomEtAnnees = new RegExp(`^(\\p{Lu}[^\\d,;:]{2,45}?)\\s+(?:born\\s+|b\\.\\s*)?${YEAR}(?:\\s*${DASH}\\s*${YEAR})?$`, "u");
const origines = /^(?:born|lives|works|worked|née?)\b/i;
const finAnnee = new RegExp(`^(.*\\S)\\s+((?:c\\.\\s*)?${YEAR}(?:\\s*${DASH}\\s*(?:${YEAR}|\\d{1,2}))?)$`);

/**
 * Convention des musées britanniques, sans ponctuation : « René Magritte
 * 1898–1967 » / « Born Belgium, … » / « Man with a Newspaper 1928 » / titre
 * traduit / technique. Rend ces lignes d'en-tête (le titre replié recollé), ou
 * null. L'année du nom seul (« Peter Doig 1959 ») est une naissance.
 */
export function enteteAnglais(lines: string[]): { champs: CartelFields; lignes: string[]; prises: number } | null {
  const nom = lines[0]?.match(nomEtAnnees);
  if (!nom || !origines.test(lines[1] ?? "")) return null;
  // Le lieu de naissance peut se replier ; le titre, lui, finit par son année.
  let fin = -1;
  for (let i = 2; i < Math.min(lines.length, 5) && fin < 0; i++) if (finAnnee.test(lines[i])) fin = i;
  if (fin < 0) return null;
  const titre = lines.slice(2, fin + 1).join(" "), t = titre.match(finAnnee)!;
  const champs: CartelFields = { artist: nom[1].trim(), artworkTitle: t[1].replace(/,$/, ""), dateText: t[2] };
  const lignes = [lines[0], lines[1], titre];
  let prises = fin + 1;
  const support = lines.findIndex((l, i) => i > fin && i <= fin + 3 && l.length < 90 && hasMediumKeyword(l) && !/[.!?]$/.test(l));
  if (support > 0) {
    champs.medium = lines[support].replace(dimRe, "").replace(/[,;]\s*$/, "").trim();
    const l = lines.slice(prises, support + 1);
    lignes.push(...l.map((x) => x.replace(/^l(?=['’]\p{Lu})/u, "L")));
    prises = support + 1;
  }
  return { champs, lignes, prises };
}

export function parseCartel(raw: string): CartelFields {
  let lines = raw.split("\n").map((l) => l.trim()).filter((l) => l.length > 1);
  const anglais = enteteAnglais(lines);
  if (anglais) {
    const { champs, lignes, prises } = anglais;
    const dims = lines.find((l) => dimRe.test(l))?.match(dimRe)![0].trim();
    const notes = [...lignes.slice(3).filter((l) => !champs.medium || !l.startsWith(champs.medium)), ...lines.slice(prises)].filter((l) => !isNoise(l));
    return { ...champs, ...(dims ? { dimensions: dims } : {}), ...(notes.length ? { notes: joinWrappedLines(notes) } : {}) };
  }
  lines = dropBilingualDuplicate(lines);
  const fields: CartelFields = {};
  const used = new Set<number>();

  // Dimensions (n'importe où)
  let dimsIdx = -1;
  lines.forEach((l, i) => {
    if (dimsIdx === -1 && dimRe.test(l)) { fields.dimensions = l.match(dimRe)![0].trim(); dimsIdx = i; }
  });

  // Technique
  let mediumIdx = -1;
  lines.forEach((l, i) => { if (mediumIdx === -1 && hasMediumKeyword(l) && !isNoise(l)) mediumIdx = i; });
  if (mediumIdx !== -1) {
    let med = lines[mediumIdx];
    const hadSeries = /de la s[ée]rie/i.test(med);
    med = med
      .replace(dimRe, "")
      .replace(/,?\s*format\b/i, "")
      .replace(/,?\s*issue de la s[ée]rie.*$/i, "")
      .replace(/,?\s*de la s[ée]rie.*$/i, "")
      .replace(/[,;]\s*$/, "")
      .trim();
    fields.medium = med;
    used.add(mediumIdx);
    if (hadSeries && mediumIdx + 1 < lines.length) used.add(mediumIdx + 1); // nom de série
  }

  // Artiste + dates de vie
  let artistIdx = -1;
  let lifeIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(lifeInline);
    if (m) { fields.artist = m[1].trim(); artistIdx = i; break; }
  }
  if (artistIdx === -1) {
    for (let i = 0; i < lines.length; i++) {
      if (used.has(i)) continue;
      if (isLifeLine(lines[i])) {
        lifeIdx = i;
        for (let j = i - 1; j >= 0; j--) {
          if (!used.has(j) && !isNoise(lines[j])) { fields.artist = lines[j].trim(); artistIdx = j; break; }
        }
        if (artistIdx !== -1) break;
      }
    }
  }
  if (artistIdx === -1) {
    for (let i = 0; i < lines.length; i++) {
      if (used.has(i) || isNoise(lines[i])) continue;
      if (looksLikeName(lines[i])) { fields.artist = lines[i].trim(); artistIdx = i; break; }
    }
  }
  if (artistIdx !== -1) used.add(artistIdx);
  if (lifeIdx !== -1) used.add(lifeIdx);

  // Titre + convention (titre-d'abord si un candidat précède l'artiste)
  const isCandidate = (i: number) =>
    i >= 0 && i < lines.length && !used.has(i) && !isNoise(lines[i]) && !isLifeLine(lines[i]) && !dateOeuvre.test(lines[i]) && i !== mediumIdx && i !== dimsIdx;
  let titleIdx = -1;
  for (let i = 0; i < artistIdx; i++) { if (isCandidate(i)) { titleIdx = i; break; } }
  if (titleIdx === -1) {
    const start = Math.max(artistIdx, lifeIdx) + 1;
    for (let i = start; i < lines.length; i++) { if (isCandidate(i)) { titleIdx = i; break; } }
  }
  let dateIdx = -1;
  if (titleIdx !== -1) {
    let title = lines[titleIdx];
    const ty = title.match(trailingYear);
    if (ty) { fields.dateText = ty[1]; title = title.replace(trailingYear, "").trim(); }
    // Objet sans auteur (« Masque Punu » / « Gabon, XIXe siècle ») : ce qu'on
    // prenait pour l'artiste est le titre, la ligne suivante sa date.
    if (artistIdx !== -1 && lifeIdx === -1 && artistIdx < titleIdx && !lifeInline.test(lines[artistIdx])
      && (siecle.test(title) || dateOeuvre.test(title))) {
      fields.dateText = title;
      title = lines[artistIdx];
      delete fields.artist;
    }
    fields.artworkTitle = title.replace(/^[«"]\s*|\s*[»"]$/g, "").trim();
    used.add(titleIdx);
  }
  // Date de l'œuvre si pas encore trouvée
  if (!fields.dateText) {
    for (let i = 0; i < lines.length; i++) {
      if (!used.has(i) && (/^(entre|between)\b/i.test(lines[i]) || dateOeuvre.test(lines[i].trim()))) { fields.dateText = lines[i].trim(); dateIdx = i; break; }
    }
  }
  if (!fields.dateText && titleIdx !== -1) {
    const nx = lines[titleIdx + 1];
    if (nx && parenYear.test(nx)) { fields.dateText = nx.match(parenYear)![1]; dateIdx = titleIdx + 1; }
  }
  if (!fields.dateText && titleIdx !== -1) {
    for (let i = titleIdx + 1; i < lines.length; i++) {
      if (used.has(i)) continue;
      if (standaloneYear.test(lines[i])) { fields.dateText = lines[i].match(standaloneYear)![1]; dateIdx = i; break; }
      if (!isNoise(lines[i]) && i !== mediumIdx && i !== dimsIdx) break;
    }
  }
  if (dateIdx !== -1) used.add(dateIdx);

  // Notes : contenu restant (descriptions, citations)
  const notes = lines
    .filter((l, i) => !used.has(i) && !isNoise(l) && !isLifeLine(l) && !standaloneYear.test(l) && i !== dimsIdx)
    .map((l) => l.trim());
  if (notes.length) fields.notes = joinWrappedLines(notes);

  return fields;
}

/**
 * Scan manuel d'un cartel déjà cadré (CartelScanModal). Même moteur que la
 * capture automatique : embarqué, réutilisé, et donc utilisable hors ligne.
 */
export async function runCartelOcr(
  file: File | Blob,
  onProgress?: (pct: number) => void,
): Promise<{ raw: string; fields: CartelFields }> {
  const { lireTexteDetaille } = await import("@/lib/capture/ocr");
  // Pas de progression fine côté moteur : on signale le départ et l'arrivée.
  onProgress?.(10);
  const { texte } = await lireTexteDetaille(file);
  onProgress?.(100);
  const raw = texte?.brut ?? "";
  return { raw, fields: texte?.champs ?? parseCartel(raw) };
}
