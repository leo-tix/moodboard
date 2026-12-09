import { z } from "zod";
import { isMoodboardFontId } from "@/lib/moodboard/fonts";
import { sanitizeCrop } from "@/lib/moodboard/imageCrop";

// Validation des écritures sur une planche (PATCH /api/moodboards/[id], ajout
// d'image depuis l'extension). Principe : TOLÉRANT envers les données
// existantes — on ne rejette que ce qui est clairement invalide ou dangereux
// (clé de stockage absolue/injectée, coordonnées non numériques, volume
// aberrant). Les champs propres à chaque type d'élément (voir
// lib/moodboard/types.ts) passent tels quels (passthrough).

// ── Clés de stockage R2 ─────────────────────────────────────────────────────

const STORAGE_KEY_RE = /^[\w\-./]+$/;
const STORAGE_KEY_MAX = 512;

/**
 * Clé R2 RELATIVE uniquement (ex. `images/<uuid>.webp`, `thumbs/…`,
 * `moodboard-audio/…`, `previews/…`, `avatars/…`). Refuse toute URL absolue
 * (`http…`, `data:`, `blob:`, `//…`), toute remontée de dossier (`..`) et
 * tout préfixe `/` : sans ce filtre, une clé forgée ferait charger aux
 * visiteurs d'une planche partagée une ressource arbitraire (pistage, contenu
 * tiers) via getImageUrl, qui rend les clés absolues telles quelles.
 */
export function isSafeStorageKey(k: string): boolean {
  if (typeof k !== "string" || k.length === 0 || k.length > STORAGE_KEY_MAX) return false;
  if (k.startsWith("/") || k.includes("..") || k.includes("//")) return false;
  // `:` est exclu par la regex, ce qui écarte déjà http:, data:, blob:…
  return STORAGE_KEY_RE.test(k);
}

const storageKey = z.string().refine(isSafeStorageKey, "Clé de stockage invalide");

/**
 * Variante TOLÉRANTE pour le contenu d'une planche existante : `getImageUrl`
 * accepte aussi des URL absolues (`https:`, `http:`, `data:`, `blob:`) et des
 * planches anciennes peuvent en contenir. Les refuser bloquerait TOUT
 * enregistrement de ces planches (le PATCH porte le canvas entier). On
 * n'écarte donc que les schémas réellement dangereux (javascript:, etc.).
 * Le durcissement complet (clés relatives uniquement) demande d'abord un
 * état des lieux des données — voir docs/securite.md.
 */
export function isAcceptableMediaRef(k: string): boolean {
  if (isSafeStorageKey(k)) return true;
  if (typeof k !== "string" || k.length > 4096) return false;
  return /^(https?:\/\/|data:image\/|data:audio\/|blob:)/i.test(k);
}

// ── Couleur de fond ─────────────────────────────────────────────────────────

const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
// rgb()/rgba() en syntaxe virgules ou espaces, valeurs numériques/pourcentages
// uniquement — aucun url(), var() ou autre fonction CSS.
const RGB_RE = /^rgba?\(\s*[\d.]+%?\s*(?:,\s*|\s+)[\d.]+%?\s*(?:,\s*|\s+)[\d.]+%?\s*(?:(?:,|\/)\s*[\d.]+%?\s*)?\)$/i;

export function isSafeBackground(v: string): boolean {
  const s = v.trim();
  return s.toLowerCase() === "transparent" || HEX_RE.test(s) || RGB_RE.test(s);
}

// ── Éléments du canvas ──────────────────────────────────────────────────────

const MAX_ELEMENTS = 5000;
const num = z.number().finite();
// Coordonnée tolérante : une valeur non numérique (NaN sérialisé en null par
// JSON, ancien bug de l'ajout par l'extension) est ramenée à une valeur par
// défaut plutôt que de faire échouer l'enregistrement de toute la planche.
const lenientNum = (fallback: number) =>
  z.preprocess((v) => (typeof v === "number" && Number.isFinite(v) ? v : fallback), num);

// ── Formes et lignes : champs optionnels ajoutés en 2026-12 ─────────────────
// Coercition plutôt que rejet (un champ invalide ne doit jamais faire échouer
// tout le PATCH) : valeur inconnue → repli sur la valeur par défaut.

const SHAPE_KINDS = ["rectangle", "ellipse", "diamond", "triangle", "star"];
const ARROWHEADS = ["none", "arrow", "triangle", "bar", "dot"];
const ROUTES = ["straight", "curved", "elbow"];

/** Normalise en place les champs propres aux formes / lignes (tolérant). */
export function sanitizeVectorFields(rec: Record<string, unknown>): void {
  if (rec.type === "shape") {
    if (!SHAPE_KINDS.includes(rec.shape as string)) rec.shape = "rectangle";
    if (rec.label != null && typeof rec.label !== "string") delete rec.label;
    if (typeof rec.label === "string" && rec.label.length > 2000) rec.label = rec.label.slice(0, 2000);
    for (const k of ["cornerRadius", "fontSize"]) {
      if (rec[k] != null && !(typeof rec[k] === "number" && Number.isFinite(rec[k]) && (rec[k] as number) >= 0)) delete rec[k];
    }
  } else if (rec.type === "linear") {
    for (const k of ["startArrowhead", "endArrowhead"]) {
      if (!ARROWHEADS.includes(rec[k] as string)) rec[k] = "none";
    }
    if (rec.route != null && !ROUTES.includes(rec.route as string)) delete rec.route;
  }
}

/**
 * Traits de dessin : les champs optionnels ajoutés avec les pinceaux
 * (opacity, simPressure, snapped) sont NETTOYÉS plutôt que refusés — une
 * valeur invalide est retirée (rendu par défaut), jamais un échec du PATCH.
 * Le reste du trait (points, outil inconnu…) passe tel quel : le rendu
 * retombe sur le stylo pour un outil inconnu.
 */
function sanitizeStrokeFields<T extends Record<string, unknown>>(el: T): T {
  if (el.type !== "stroke") return el;
  const stroke = el.stroke;
  if (!stroke || typeof stroke !== "object" || Array.isArray(stroke)) return el;
  const st = { ...(stroke as Record<string, unknown>) };
  let changed = false;
  if ("opacity" in st) {
    const o = st.opacity;
    if (typeof o === "number" && Number.isFinite(o)) {
      const c = Math.max(0, Math.min(1, o));
      if (c !== o) { st.opacity = c; changed = true; }
    } else { delete st.opacity; changed = true; }
  }
  for (const k of ["simPressure", "snapped"] as const) {
    if (k in st && typeof st[k] !== "boolean") { delete st[k]; changed = true; }
  }
  return changed ? { ...el, stroke: st } : el;
}

/** Socle commun à tous les éléments ; le reste des champs passe tel quel. */
export const canvasElementSchema = z
  .object({
    id: z.string().min(1).max(200),
    type: z.string().min(1).max(50),
    x: lenientNum(0),
    y: lenientNum(0),
    w: lenientNum(100),
    h: lenientNum(100),
    // Optionnel par tolérance : d'anciennes planches peuvent ne pas l'avoir
    // (le code serveur fait déjà `e.zIndex ?? 0`).
    zIndex: z.preprocess((v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined), num.optional()),
  })
  .passthrough()
  .superRefine((el, ctx) => {
    const rec = el as Record<string, unknown>;
    if (el.type === "image") {
      if (typeof rec.storageKey !== "string" || !isAcceptableMediaRef(rec.storageKey)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["storageKey"], message: "Clé d'image invalide" });
      }
      if (rec.thumbnailKey != null && (typeof rec.thumbnailKey !== "string" || !isAcceptableMediaRef(rec.thumbnailKey))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["thumbnailKey"], message: "Clé de vignette invalide" });
      }
    } else if (el.type === "audio") {
      if (rec.storageKey != null && (typeof rec.storageKey !== "string" || !isAcceptableMediaRef(rec.storageKey))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["storageKey"], message: "Clé audio invalide" });
      }
      // authorImage n'est PAS contrôlé : User.image peut légitimement être une
      // URL absolue (avatar OAuth).
    }
  })
  .transform((el) => {
    sanitizeVectorFields(el as Record<string, unknown>);
    return el;
  })
  // Recadrage d'image (optionnel) : normalisé, ou retiré s'il est invalide —
  // jamais une cause d'échec de l'enregistrement.
  .transform((el) => {
    const rec = el as Record<string, unknown>;
    if (el.type === "image" && "crop" in rec) {
      const crop = sanitizeCrop(rec.crop);
      if (crop) rec.crop = crop;
      else delete rec.crop;
    }
    return el;
  })
  .transform((el) => sanitizeStrokeFields(el))
  .transform((el) => sanitizeTextStyle(el));

/**
 * Champs de mise en forme du texte (texte, post-it, label de forme — ajoutés
 * 2026-12, tous OPTIONNELS). Une valeur invalide est RETIRÉE (l'élément
 * retombe sur le défaut) plutôt que de faire échouer tout le PATCH.
 */
function sanitizeTextStyle<T extends { type: string }>(el: T): T {
  if (el.type !== "text" && el.type !== "sticky" && el.type !== "shape") return el;
  const rec = { ...(el as Record<string, unknown>) };
  const drop = (k: string) => { delete rec[k]; };
  if ("fontFamily" in rec && !isMoodboardFontId(rec.fontFamily)) drop("fontFamily");
  if (el.type === "text") {
    if ("autoWidth" in rec && typeof rec.autoWidth !== "boolean") drop("autoWidth");
    if ("underline" in rec && typeof rec.underline !== "boolean") drop("underline");
    if ("strike" in rec && typeof rec.strike !== "boolean") drop("strike");
    if ("lineHeight" in rec) {
      const v = rec.lineHeight;
      if (typeof v !== "number" || !Number.isFinite(v)) drop("lineHeight");
      else rec.lineHeight = Math.min(4, Math.max(0.5, v));
    }
    if ("letterSpacing" in rec) {
      const v = rec.letterSpacing;
      if (typeof v !== "number" || !Number.isFinite(v)) drop("letterSpacing");
      else rec.letterSpacing = Math.min(2, Math.max(-0.5, v));
    }
    if ("backgroundColor" in rec && (typeof rec.backgroundColor !== "string" || !isSafeBackground(rec.backgroundColor))) {
      drop("backgroundColor");
    }
  }
  return rec as T;
}

// ── PATCH planche ───────────────────────────────────────────────────────────

export const moodboardPatchSchema = z.object({
  // Tronqué plutôt que rejeté : un refus bloquerait l'enregistrement.
  title: z.string().trim().transform((t) => t.slice(0, 200)).optional(),
  background: z.string().max(100).refine(isSafeBackground, "Couleur de fond invalide").optional(),
  canvasData: z.array(canvasElementSchema).max(MAX_ELEMENTS).optional(),
  // Champ hérité (traits Apple Pencil d'avant la migration StrokeElement) :
  // accepté tel quel pour ne pas casser un client qui l'enverrait encore.
  pencilStrokes: z.array(z.object({}).passthrough()).max(MAX_ELEMENTS).optional(),
  /** updatedAt connu du client — détection de conflit d'écriture. */
  baseUpdatedAt: z.string().datetime({ offset: true }).optional(),
});

export type MoodboardPatchInput = z.infer<typeof moodboardPatchSchema>;
export type CanvasElementInput = z.infer<typeof canvasElementSchema>;

// ── Ajout d'image (extension Chrome) ────────────────────────────────────────

const dimension = z.number().finite().positive().max(100_000);

export const moodboardItemCreateSchema = z.object({
  inspirationId: z.string().min(1).max(200),
  storageKey,
  thumbnailKey: storageKey.optional().nullable(),
  width: dimension,
  height: dimension,
  // Titre plafonné à 300 caractères : tronqué plutôt que rejeté (l'extension
  // ignore les erreurs de cette route, un rejet ferait perdre l'ajout).
  title: z
    .string()
    .max(5000)
    .optional()
    .transform((t) => (t ?? "").slice(0, 300)),
});

export type MoodboardItemCreateInput = z.infer<typeof moodboardItemCreateSchema>;
