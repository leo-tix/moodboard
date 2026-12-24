"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Loader2, Maximize, RotateCcw, ScanLine, X } from "lucide-react";
import { useBackToClose } from "@/hooks/useBackToClose";
import { cn } from "@/lib/utils";
import { loadImageForCanvas } from "@/lib/image/loadForCanvas";
import { fetchAvecDelai } from "@/lib/offline/http";
import { CADRE_PLEIN, cadreValide, redresserPixels } from "@/lib/capture/geometrie";
import { detecterCadre } from "@/lib/capture/vision";
import { estCadre, type Cadre, type Point } from "@/lib/capture/types";
import { CorrectionRefusee, dessiner, enBlob, etatOriginal } from "./corrections";
import { useOccupe } from "@/lib/offline/occupe";
import { useDialogue } from "./useDialogue";

// Recadrage A POSTERIORI d'une photo : quatre coins indépendants (la photo est
// redressée en perspective), depuis l'original toujours conservé. Rien n'est
// détruit : « Photo entière » rend l'image d'origine, à tout moment.

export interface ResultatRecadrage {
  storageKey: string;
  thumbnailKey: string;
  width: number;
  height: number;
}

/** Photo qui n'est pas (seulement) sur le serveur : l'appareil photo de visite
 *  recadre ainsi une prise encore en file, sans réseau. Doit être stable. */
export interface SourceRecadrage {
  charger: () => Promise<{ image: HTMLImageElement; cadre: Cadre | null }>;
  /** `null` = photo entière. Rejette avec `CorrectionRefusee` pour un motif lisible. */
  enregistrer: (cadre: Cadre | null) => Promise<void>;
}

const COINS = ["Coin haut gauche", "Coin haut droit", "Coin bas droit", "Coin bas gauche"] as const;
const COTES = ["Bord haut", "Bord droit", "Bord bas", "Bord gauche"] as const;
/** Marge autour de l'image : un coin collé au bord reste saisissable, et loin
 *  de la zone du geste « retour » d'iOS. */
const MARGE = 30;
const LOUPE = 124;
const GROSSISSEMENT = 2.6;

const borne = (n: number) => Math.min(1, Math.max(0, n));
const copie = (c: Cadre): Cadre => c.map((p) => ({ ...p })) as Cadre;
const estPlein = (c: Cadre) => c.every((p, i) => Math.abs(p.x - CADRE_PLEIN[i].x) < 0.002 && Math.abs(p.y - CADRE_PLEIN[i].y) < 0.002);
const pareil = (a: Cadre, b: Cadre) => a.every((p, i) => Math.abs(p.x - b[i].x) < 1e-4 && Math.abs(p.y - b[i].y) < 1e-4);

/** `coin i`, `bord i` (entre i et i+1), ou le cadre entier. */
type Prise = { type: "coin" | "bord"; i: number } | { type: "tout" };

/** Déplace une prise ; `null` si le résultat ne serait plus un quadrilatère. */
function deplacer(depart: Cadre, prise: Prise, dx: number, dy: number): Cadre | null {
  const c = copie(depart);
  const indices = prise.type === "tout" ? [0, 1, 2, 3] : prise.type === "coin" ? [prise.i] : [prise.i, (prise.i + 1) % 4];
  // Plusieurs coins ensemble : la même translation pour tous, bornée d'un bloc,
  // sinon le cadre s'écraserait contre le bord de la photo.
  for (const i of indices) {
    dx = Math.min(1 - depart[i].x, Math.max(-depart[i].x, dx));
    dy = Math.min(1 - depart[i].y, Math.max(-depart[i].y, dy));
  }
  for (const i of indices) c[i] = { x: borne(depart[i].x + dx), y: borne(depart[i].y + dy) };
  return cadreValide(c) ? c : null;
}

async function chargerDuServeur(inspirationId: string) {
  const { originalKey, cadre } = await etatOriginal(inspirationId);
  if (!originalKey) throw new CorrectionRefusee("Cette photo ne peut pas être recadrée.");
  return { image: await loadImageForCanvas(originalKey), cadre };
}

async function recadrerSurServeur(inspirationId: string, cadre: Cadre | null): Promise<ResultatRecadrage> {
  const res = await fetchAvecDelai(`/api/inspirations/${inspirationId}/recadrer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cadre }),
  });
  const d = (await res.json().catch(() => ({}))) as Partial<ResultatRecadrage> & { error?: string };
  if (!res.ok || !d.storageKey) {
    throw new CorrectionRefusee(d.error || `Le recadrage n'a pas été enregistré (erreur ${res.status}). Tes réglages sont gardés, réessaie.`);
  }
  return d as ResultatRecadrage;
}

type Proprietes = { titre?: string; onClose: () => void } & (
  | {
    /** Identifiant de l'image (bibliothèque comme carnet). */
    inspirationId: string;
    source?: undefined;
    /** Nouvelle image servie — les clés changent, l'appelant remplace les siennes. */
    onSaved: (r: ResultatRecadrage) => void;
  }
  | { source: SourceRecadrage; inspirationId?: undefined; onSaved: () => void }
);

export function RecadrageModal(props: Proprietes) {
  const { inspirationId, source, titre, onClose } = props;
  const boiteRef = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [erreurChargement, setErreurChargement] = useState<string | null>(null);
  const [essai, setEssai] = useState(0);
  const [cadre, setCadre] = useState<Cadre>(() => copie(CADRE_PLEIN));
  const [initial, setInitial] = useState<Cadre>(() => copie(CADRE_PLEIN));
  const [detection, setDetection] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const enCours = useRef(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [active, setActive] = useState<Prise | null>(null);

  // Une fois fermée (croix, retour), plus rien ne doit agir : ni une détection
  // ni un enregistrement qui répondrait après coup.
  const vivante = useRef(true);
  useEffect(() => { vivante.current = true; return () => { vivante.current = false; }; }, []);
  const fermer = useCallback(() => { if (!envoi) onClose(); }, [envoi, onClose]);
  useBackToClose(true, fermer);
  useOccupe("recadrage");
  useDialogue(boiteRef, { actif: true, onEchap: fermer });

  // Dernier geste de l'utilisateur : une détection lancée AVANT ne doit pas
  // écraser les coins qu'il vient de poser.
  const gestes = useRef(0);

  const detecter = useCallback(async (img: HTMLImageElement, aLaDemande: boolean): Promise<Cadre | null> => {
    const avant = gestes.current;
    setDetection(true);
    if (aLaDemande) setMessage(null);
    try {
      const r = await detecterCadre(await enBlob(img, 1600));
      if (!vivante.current || avant !== gestes.current) return null;
      if (r.cadre) {
        setCadre(copie(r.cadre));
        setMessage("Cadre trouvé automatiquement — ajuste les coins si besoin.");
        return r.cadre;
      }
      if (aLaDemande) setMessage("Aucun cadre net trouvé — place les coins à la main.");
    } catch {
      if (vivante.current && aLaDemande) setMessage("La détection n'a pas abouti — place les coins à la main.");
    } finally {
      if (vivante.current) setDetection(false);
    }
    return null;
  }, []);

  useEffect(() => {
    let annule = false;
    let aLiberer: string | null = null;
    const liberer = () => { if (aLiberer) URL.revokeObjectURL(aLiberer); aLiberer = null; };
    (async () => {
      setErreurChargement(null);
      try {
        const { image: img, cadre: connu } = source ? await source.charger() : await chargerDuServeur(inspirationId);
        if (img.src.startsWith("blob:")) aLiberer = img.src;
        if (annule) { liberer(); return; }
        const depart = estCadre(connu) ? copie(connu) : copie(CADRE_PLEIN);
        setInitial(depart);
        setCadre(depart);
        setImage(img);
        // Jamais recadrée : on propose d'emblée, l'utilisateur n'a qu'à valider.
        if (!estCadre(connu)) void detecter(img, false);
      } catch (err) {
        if (annule) return;
        setErreurChargement(err instanceof CorrectionRefusee ? err.message
          : navigator.onLine === false || err instanceof TypeError || (err as Error)?.name === "AbortError"
            ? "Pas de connexion — la photo d'origine n'a pas pu être chargée."
            : "La photo d'origine n'a pas pu être chargée.");
      }
    })();
    return () => { annule = true; liberer(); };
  }, [inspirationId, source, essai, detecter]);

  const poser = useCallback((c: Cadre) => { gestes.current++; setMessage(null); setErreur(null); setCadre(c); }, []);

  const enregistrer = async () => {
    // Verrou synchrone : un double appui part avant que `envoi` n'ait rendu.
    if (enCours.current || !image) return;
    enCours.current = true;
    setEnvoi(true);
    setErreur(null);
    const voulu = estPlein(cadre) ? null : cadre;
    try {
      if (props.source) {
        await props.source.enregistrer(voulu);
        if (vivante.current) props.onSaved();
      } else {
        const r = await recadrerSurServeur(props.inspirationId, voulu);
        if (vivante.current) props.onSaved(r);
      }
    } catch (err) {
      if (!vivante.current) return;
      setErreur(err instanceof CorrectionRefusee ? err.message
        : "Pas de connexion — rien n'est perdu, tes coins restent en place. Réessaie quand le réseau revient.");
      enCours.current = false;
      setEnvoi(false);
    }
  };

  if (typeof document === "undefined") return null;

  const modifie = !pareil(cadre, initial);

  return createPortal(
    <div
      ref={boiteRef}
      role="dialog"
      aria-modal="true"
      aria-label={titre ? `Recadrer « ${titre} »` : "Recadrer la photo"}
      tabIndex={-1}
      className="fixed inset-0 z-[95] bg-[#0a0a0a] text-white flex flex-col landscape:flex-row outline-none select-none overscroll-none [-webkit-touch-callout:none] [&_button:focus-visible]:outline-2! [&_button:focus-visible]:outline-[#7db4ff]!"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }}
    >
      <div className="relative flex-1 min-h-0 min-w-0 flex flex-col">
        {/* Téléphone couché : la hauteur manque, l'en-tête flotte à côté de la photo. */}
        <div className="flex items-center gap-2 pl-2 pr-4 h-14 flex-shrink-0 max-lg:landscape:absolute max-lg:landscape:z-10 max-lg:landscape:top-0 max-lg:landscape:left-0 max-lg:landscape:pr-0">
          <button type="button" onClick={fermer} disabled={envoi} aria-label="Annuler le recadrage" className="w-11 h-11 flex items-center justify-center rounded-full text-white/80 hover:bg-white/10 disabled:opacity-40 transition-colors">
            <X size={20} strokeWidth={2} />
          </button>
          <div className="min-w-0 max-lg:landscape:sr-only">
            <p className="text-sm font-medium truncate">Recadrer</p>
            {titre && <p className="text-[11px] text-white/55 truncate">{titre}</p>}
          </div>
        </div>

        {erreurChargement ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 px-8 text-center">
            <p role="alert" className="text-sm text-white/80 leading-relaxed max-w-xs">{erreurChargement}</p>
            <button type="button" onClick={() => setEssai((n) => n + 1)} className="h-11 px-5 rounded-full bg-white text-black text-sm font-medium">Réessayer</button>
          </div>
        ) : !image ? (
          <div className="flex-1 flex items-center justify-center" role="status" aria-label="Chargement de la photo d'origine">
            <Loader2 size={22} className="animate-spin text-white/60" />
          </div>
        ) : (
          <Scene image={image} cadre={cadre} active={active} setActive={setActive} onChange={poser} bloque={envoi} />
        )}
      </div>

      {image && !erreurChargement && (
        <div
          className="flex-shrink-0 landscape:w-72 landscape:border-l landscape:border-white/10 px-4 pt-3 flex flex-col gap-3 landscape:justify-end"
          style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
        >
          <div className="flex landscape:flex-col landscape:flex-1 landscape:min-h-0 items-center gap-4">
            <Apercu image={image} cadre={cadre} />
            <div className="flex-1 landscape:flex-none landscape:w-full min-w-0 flex flex-col gap-2">
              <div className="flex gap-2">
                <Outil onClick={() => { void detecter(image, true); }} disabled={detection || envoi} icone={detection ? <Loader2 size={16} className="animate-spin" /> : <ScanLine size={16} strokeWidth={2} />}>Auto</Outil>
                <Outil onClick={() => poser(copie(CADRE_PLEIN))} disabled={envoi || estPlein(cadre)} icone={<Maximize size={16} strokeWidth={2} />}>Entière</Outil>
                <Outil onClick={() => poser(copie(initial))} disabled={envoi || !modifie} icone={<RotateCcw size={16} strokeWidth={2} />} label="Revenir au recadrage de départ" />
              </div>
              <p role="status" className="text-xs text-white/60 leading-snug min-h-[2.1rem]">
                {detection && !message ? "Recherche du cadre…" : message ?? (estPlein(cadre) ? "Photo entière : tire les coins sur l'œuvre." : "La photo d'origine reste conservée.")}
              </p>
            </div>
          </div>
          {erreur && <p role="alert" className="rounded-xl bg-red-500/15 border border-red-400/40 px-3 py-2.5 text-xs text-red-200 leading-snug">{erreur}</p>}
          <button
            type="button"
            onClick={enregistrer}
            disabled={envoi}
            className="h-12 w-full rounded-full bg-white text-black text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-60 active:scale-[0.98] transition-transform"
          >
            {envoi ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} strokeWidth={2.4} />}
            {envoi ? "Enregistrement…" : erreur ? "Réessayer" : "Enregistrer"}
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}

function Outil({ icone, children, label, ...rest }: { icone: React.ReactNode; children?: React.ReactNode; label?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn("h-11 rounded-full bg-white/10 text-sm text-white/90 flex items-center justify-center gap-2 disabled:opacity-35 hover:bg-white/15 transition-colors", children ? "flex-1 px-3" : "w-11 flex-shrink-0")}
      {...rest}
    >
      {icone}{children}
    </button>
  );
}

/** La photo et ses poignées. Toutes les positions sont en fractions. */
function Scene({ image, cadre, active, setActive, onChange, bloque }: {
  image: HTMLImageElement; cadre: Cadre; active: Prise | null; setActive: (p: Prise | null) => void; onChange: (c: Cadre) => void; bloque: boolean;
}) {
  const zoneRef = useRef<HTMLDivElement>(null);
  const [taille, setTaille] = useState<{ w: number; h: number } | null>(null);
  const glisse = useRef<{ prise: Prise; x: number; y: number; depart: Cadre; id: number } | null>(null);
  const [auDoigt, setAuDoigt] = useState(false);

  useEffect(() => {
    const zone = zoneRef.current;
    if (!zone) return;
    const mesurer = () => {
      const dw = zone.clientWidth - MARGE * 2, dh = zone.clientHeight - MARGE * 2;
      if (dw <= 0 || dh <= 0) return;
      const e = Math.min(dw / image.naturalWidth, dh / image.naturalHeight);
      setTaille({ w: image.naturalWidth * e, h: image.naturalHeight * e });
    };
    mesurer();
    const ro = new ResizeObserver(mesurer);
    ro.observe(zone);
    return () => ro.disconnect();
  }, [image]);

  const saisir = (prise: Prise, e: React.PointerEvent) => {
    if (bloque || glisse.current || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    (e.currentTarget as HTMLElement).focus?.({ preventScroll: true });
    glisse.current = { prise, x: e.clientX, y: e.clientY, depart: cadre, id: e.pointerId };
    setActive(prise);
    setAuDoigt(true);
  };
  const bouger = (e: React.PointerEvent) => {
    const g = glisse.current;
    if (!g || !taille || g.id !== e.pointerId) return;
    // Déplacement RELATIF : on peut saisir la poignée par le bord, le doigt ne
    // couvre pas le coin qu'on ajuste.
    const c = deplacer(g.depart, g.prise, (e.clientX - g.x) / taille.w, (e.clientY - g.y) / taille.h);
    if (c) onChange(c);
  };
  const lacher = (e: React.PointerEvent) => {
    if (glisse.current?.id !== e.pointerId) return;
    glisse.current = null;
    setActive(null);
    setAuDoigt(false);
  };
  const auClavier = (prise: Prise) => (e: React.KeyboardEvent) => {
    if (!taille || bloque) return;
    const pas = e.shiftKey ? 12 : 1.5; // px affichés
    const d = { ArrowLeft: [-pas, 0], ArrowRight: [pas, 0], ArrowUp: [0, -pas], ArrowDown: [0, pas] }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const c = deplacer(cadre, prise, d[0] / taille.w, d[1] / taille.h);
    if (c) onChange(c);
    setActive(prise);
  };

  const points = cadre.map((p) => `${p.x * 100},${p.y * 100}`).join(" ");
  const pct = (p: Point) => ({ left: `${p.x * 100}%`, top: `${p.y * 100}%` });
  const evenements = { onPointerMove: bouger, onPointerUp: lacher, onPointerCancel: lacher };

  return (
    <div ref={zoneRef} className="relative flex-1 min-h-0 flex items-center justify-center touch-none overflow-hidden">
      {taille && (
        <div className="relative flex-shrink-0" style={{ width: taille.w, height: taille.h }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={image.src} crossOrigin={image.crossOrigin ? "anonymous" : undefined} alt="Photo d'origine" draggable={false} className="absolute inset-0 w-full h-full pointer-events-none" />
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full overflow-visible" aria-hidden>
            <path d={`M0,0H100V100H0Z M${points.split(" ").join("L")}Z`} fillRule="evenodd" fill="rgba(0,0,0,0.6)" />
            <polygon points={points} fill="transparent" stroke="rgba(0,0,0,0.55)" strokeWidth={4} vectorEffect="non-scaling-stroke" />
            <polygon
              points={points}
              fill="transparent"
              stroke="white"
              strokeWidth={1.75}
              vectorEffect="non-scaling-stroke"
              className="cursor-move"
              onPointerDown={(e) => saisir({ type: "tout" }, e)}
              {...evenements}
            />
          </svg>

          {COTES.map((nom, i) => {
            const a = cadre[i], b = cadre[(i + 1) % 4];
            const angle = Math.atan2((b.y - a.y) * taille.h, (b.x - a.x) * taille.w) * (180 / Math.PI);
            const longueur = Math.hypot((b.x - a.x) * taille.w, (b.y - a.y) * taille.h);
            // Bord trop court : sa poignée recouvrirait celles des coins.
            if (longueur < 116) return null;
            return (
              <button
                key={nom}
                type="button"
                aria-label={`${nom} — flèches pour déplacer`}
                onPointerDown={(e) => saisir({ type: "bord", i }, e)}
                onKeyDown={auClavier({ type: "bord", i })}
                onBlur={() => setActive(null)}
                {...evenements}
                className="absolute w-11 h-11 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center touch-none cursor-move outline-none group"
                style={{ ...pct({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), outline: "none" }}
              >
                <span className="block w-7 h-[6px] rounded-full bg-white shadow-[0_0_0_1.5px_rgba(0,0,0,0.45)] group-focus-visible:ring-2 group-focus-visible:ring-[#7db4ff]" style={{ transform: `rotate(${angle}deg)` }} />
              </button>
            );
          })}

          {COINS.map((nom, i) => (
            <button
              key={nom}
              type="button"
              aria-label={`${nom}, ${Math.round(cadre[i].x * 100)} % à droite, ${Math.round(cadre[i].y * 100)} % vers le bas — flèches pour déplacer, Majuscule pour aller plus vite`}
              onPointerDown={(e) => saisir({ type: "coin", i }, e)}
              onKeyDown={auClavier({ type: "coin", i })}
              onBlur={() => setActive(null)}
              {...evenements}
              className="absolute w-14 h-14 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center touch-none cursor-grab active:cursor-grabbing outline-none group"
              // L'anneau est sur le rond ; le contour global ferait un carré.
              style={{ ...pct(cadre[i]), outline: "none" }}
            >
              <span className={cn(
                "block w-6 h-6 rounded-full border-[2.5px] border-white bg-white/25 shadow-[0_0_0_1.5px_rgba(0,0,0,0.45)] transition-transform group-focus-visible:ring-2 group-focus-visible:ring-[#7db4ff] group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-black",
                active?.type === "coin" && active.i === i && auDoigt && "scale-50",
              )} />
            </button>
          ))}

          {active?.type === "coin" && <Loupe image={image} cadre={cadre} i={active.i} taille={taille} />}
        </div>
      )}
    </div>
  );
}

/** Loupe au-dessus du doigt (ou à côté, près du haut) : on voit le coin exact. */
function Loupe({ image, cadre, i, taille }: { image: HTMLImageElement; cadre: Cadre; i: number; taille: { w: number; h: number } }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const p = cadre[i];
  const px = p.x * taille.w, py = p.y * taille.h;

  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    c.width = LOUPE * dpr;
    c.height = LOUPE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, LOUPE, LOUPE);
    const m = LOUPE / 2;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, m - px * GROSSISSEMENT, m - py * GROSSISSEMENT, taille.w * GROSSISSEMENT, taille.h * GROSSISSEMENT);
    // Les deux bords qui partent du coin, pour les aligner sur ceux de l'œuvre.
    for (const [couleur, epaisseur] of [["rgba(0,0,0,0.5)", 3.5], ["#fff", 1.5]] as const) {
      ctx.strokeStyle = couleur;
      ctx.lineWidth = epaisseur;
      ctx.beginPath();
      for (const v of [cadre[(i + 3) % 4], cadre[(i + 1) % 4]]) {
        ctx.moveTo(m, m);
        ctx.lineTo(m + (v.x * taille.w - px) * GROSSISSEMENT, m + (v.y * taille.h - py) * GROSSISSEMENT);
      }
      ctx.stroke();
    }
  }, [image, cadre, i, px, py, taille]);

  const ecart = LOUPE / 2 + 44;
  const enHaut = py < LOUPE + 20;
  const x = enHaut ? px + (px < taille.w / 2 ? ecart + 20 : -ecart - 20) : Math.min(taille.w - LOUPE / 2 + 16, Math.max(LOUPE / 2 - 16, px));
  const y = enHaut ? Math.max(LOUPE / 2 - 16, py) : py - ecart;
  return (
    <canvas
      ref={ref}
      aria-hidden
      className="absolute pointer-events-none rounded-full border-2 border-white shadow-2xl shadow-black/70 -translate-x-1/2 -translate-y-1/2"
      style={{ width: LOUPE, height: LOUPE, left: x, top: y }}
    />
  );
}

/** Résultat EN DIRECT : la perspective est redressée à chaque mouvement, sur
 *  une copie réduite (l'image définitive est calculée par le serveur). */
function Apercu({ image, cadre }: { image: HTMLImageElement; cadre: Cadre }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const sourceRef = useRef<{ image: HTMLImageElement; pixels: ImageData } | null>(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const c = ref.current;
      if (!c) return;
      try {
        if (sourceRef.current?.image !== image) {
          const s = dessiner(image, 900);
          sourceRef.current = { image, pixels: s.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, s.width, s.height) };
        }
        const { pixels } = sourceRef.current!;
        const r = redresserPixels({ data: pixels.data, width: pixels.width, height: pixels.height, channels: 4 }, cadre, { maxDim: 420 });
        c.width = r.width;
        c.height = r.height;
        c.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(r.data), r.width, r.height), 0, 0);
      } catch { /* cadre passagèrement dégénéré : l'aperçu précédent reste */ }
    });
    return () => cancelAnimationFrame(raf);
  }, [image, cadre]);

  return (
    <div className="flex-shrink-0 w-24 h-24 landscape:w-full landscape:h-auto landscape:flex-1 landscape:min-h-0 rounded-xl bg-white/[0.06] flex items-center justify-center p-1.5 overflow-hidden">
      <canvas ref={ref} role="img" aria-label="Aperçu du résultat" className="max-w-full max-h-full" />
    </div>
  );
}
