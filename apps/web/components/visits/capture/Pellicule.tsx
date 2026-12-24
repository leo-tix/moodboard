"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Clock3, CloudOff, Crop, FileText, ImageIcon, Loader2, Mic, RefreshCw, ScanText, StickyNote, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useDialogue } from "./useDialogue";
import { AudioPlayer } from "@/components/visits/AudioPlayer";
import type { CaptureVue } from "@/lib/capture/file";
import type { Cadre } from "@/lib/capture/types";
import type { Correction } from "./corrections";

// Les dernières captures, sous le viseur : ce que chacune DEVIENT, en vrai.
// Aucun état n'est inventé ici — il vient de la file (useCapturesVisite), sauf
// l'instant qui sépare l'appui de l'écriture sur l'appareil.

export type EtatVue = "ecriture" | "echec" | CaptureVue["etat"];

export interface ElementPellicule {
  cle: string;
  prisLe: number;
  etat: EtatVue;
  /** Aperçu de la file (recadré une fois analysé), sinon vignette du viseur. */
  vignette: string | null;
  /** Photo d'origine, tant qu'elle est encore en mémoire. */
  originalUrl: string | null;
  /** Recadrage retenu ; `null` = photo entière ; absent = pas encore analysée. */
  cadre?: Cadre | null;
  /** Dernier cadre connu : on peut y revenir après « Entière ». */
  cadreConnu?: Cadre | null;
  /** Correction demandée d'ici, pas encore appliquée. */
  correction?: Correction;
  /** Pourquoi la dernière correction n'a pas été appliquée. */
  refus?: string;
  vue?: CaptureVue;
}

/** Texte nu d'un HTML produit par la lecture automatique (affichage sûr). */
export function texteNu(html: string | undefined): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|h[1-6]|li|blockquote)>/gi, "\n\n"), "text/html");
  return (doc.body.textContent ?? "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

export function libelleEtat(e: ElementPellicule, horsLigne: boolean): string {
  if (e.correction) return e.correction.vers === "texte" ? "Lecture du texte…" : "Correction en cours…";
  switch (e.etat) {
    case "ecriture": return "Enregistrement sur l'appareil…";
    case "echec": return "Pas gardée sur l'appareil";
    case "analyse": return "Analyse en cours…";
    case "attente": return horsLigne ? "Gardée, partira au retour du réseau" : "Gardée, envoi à suivre";
    case "envoi": return "Envoi dans le carnet…";
    case "envoyee": return "Dans le carnet";
    case "refusee": return "Refusée par le serveur";
  }
}

export function libelleNature(e: ElementPellicule): string {
  const n = e.vue?.nature;
  if (n === "note") return "Note";
  if (n === "memo") return "Mémo vocal";
  if (n === "texte") return "Texte lu";
  if (n === "oeuvre") return e.cadre ? "Œuvre recadrée" : "Photo entière";
  return "Photo";
}

/** Vignette au FORMAT de l'image (bornée) : une œuvre recadrée se reconnaît à sa
 *  silhouette, sans avoir à l'ouvrir. */
function Vignette({ src, estompee }: { src: string; estompee: boolean }) {
  const [format, setFormat] = useState(1);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      onLoad={(e) => { const i = e.currentTarget; if (i.naturalHeight) setFormat(Math.min(1.6, Math.max(0.79, i.naturalWidth / i.naturalHeight))); }}
      className={cn("h-full max-w-none object-cover", estompee && "opacity-60")}
      style={{ width: `${3.5 * format}rem` }}
    />
  );
}

function Pastille({ etat, horsLigne }: { etat: EtatVue; horsLigne: boolean }) {
  const base = "absolute -bottom-1 -right-1 w-[22px] h-[22px] rounded-full flex items-center justify-center border-2 border-black";
  if (etat === "echec" || etat === "refusee") return <span className={cn(base, "bg-red-500 text-white")}><AlertTriangle size={11} strokeWidth={2.6} /></span>;
  if (etat === "envoyee") return <span className={cn(base, "bg-white text-black")}><Check size={12} strokeWidth={3} /></span>;
  if (etat === "attente") return <span className={cn(base, "bg-[#3a3a3a] text-white/90")}>{horsLigne ? <CloudOff size={11} strokeWidth={2.4} /> : <Clock3 size={12} strokeWidth={2.4} />}</span>;
  return <span className={cn(base, "bg-[#3a3a3a] text-white/90")}><Loader2 size={12} strokeWidth={2.6} className="animate-spin" /></span>;
}

export function Pellicule({ elements, horsLigne, onOuvrir }: {
  elements: ElementPellicule[]; horsLigne: boolean; onOuvrir: (cle: string) => void;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const nombre = elements.length;
  const auBout = useRef(true);
  // Ordre du carnet, de gauche à droite : la dernière prise est au bout. Une
  // vignette s'élargit quand son texte est lu — on y reste collé, sauf si
  // l'utilisateur est remonté dans la bande.
  useEffect(() => { auBout.current = true; }, [nombre]);
  useEffect(() => {
    const ul = ref.current;
    if (ul && auBout.current) ul.scrollLeft = ul.scrollWidth;
  }, [elements]);

  return (
    <ul
      ref={ref}
      onScroll={(e) => { const u = e.currentTarget; auBout.current = u.scrollWidth - u.clientWidth - u.scrollLeft < 40; }}
      aria-label="Dernières captures"
      className="flex items-center gap-2.5 overflow-x-auto scrollbar-none px-4 h-[72px] flex-shrink-0 overscroll-x-contain"
    >
      {elements.length === 0 && (
        <li className="w-full text-center text-xs text-white/60 leading-snug px-4">
          Déclenche : l&apos;œuvre est recadrée, le cartel est lu, tout se range dans le carnet.
        </li>
      )}
      {elements.map((e, i) => {
        const mots = e.vue && e.vue.nature !== "oeuvre" ? texteNu(e.vue.texteHtml) : "";
        const n = e.vue?.nature;
        const alerte = e.etat === "echec" || e.etat === "refusee";
        return (
          <li key={e.cle} className={cn("flex-shrink-0", i === 0 && "ml-auto")}>
            <button
              type="button"
              onClick={() => onOuvrir(e.cle)}
              aria-label={`${libelleNature(e)}${mots ? ` : ${mots.slice(0, 60)}` : ""}. ${libelleEtat(e, horsLigne)}`}
              className={cn(
                "relative h-14 rounded-xl flex items-center bg-white/10 text-left active:scale-95 transition-transform",
                mots ? "pr-3 max-w-[11.5rem]" : "",
                alerte && "ring-2 ring-red-500",
              )}
            >
              <span className="relative min-w-11 h-14 flex-shrink-0 rounded-xl overflow-hidden bg-white/10 flex items-center justify-center text-white/70">
                {n === "note"
                  ? <StickyNote size={18} strokeWidth={1.75} className="mx-[19px]" />
                  : n === "memo"
                  ? <Mic size={18} strokeWidth={1.75} className="mx-[19px]" />
                  : e.vignette
                    ? <Vignette src={e.vignette} estompee={!!e.correction || e.etat === "ecriture" || e.etat === "analyse"} />
                    : <ImageIcon size={18} strokeWidth={1.75} className="mx-[19px]" />}
              </span>
              {n === "oeuvre" && e.cadre && (
                <span aria-hidden className="absolute top-1 left-1 w-[18px] h-[18px] rounded-full bg-black/70 text-white flex items-center justify-center"><Crop size={10} strokeWidth={2.6} /></span>
              )}
              {mots && <span className="ml-2.5 text-[11px] leading-[1.25] text-white/90 line-clamp-3 min-w-0">{mots.slice(0, 90)}</span>}
              <Pastille etat={e.correction ? "analyse" : e.etat} horsLigne={horsLigne} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Coup d'œil sur une capture : ce qu'elle est devenue, et de quoi le corriger
 *  sur place — ce qui est affiché est ce qui est (ou sera) dans le carnet. */
export function CoupDOeil({ element, horsLigne, onClose, onReessayer, onCorriger, onRecadrer }: {
  element: ElementPellicule;
  horsLigne: boolean;
  onClose: () => void;
  /** Écriture ou envoi en échec. */
  onReessayer?: () => void;
  onCorriger: (c: Correction) => void;
  /** Ajuster le cadre à la main. */
  onRecadrer: () => void;
}) {
  const boiteRef = useRef<HTMLDivElement>(null);
  const fermer = useCallback(() => onClose(), [onClose]);
  useBackToClose(true, fermer);
  useDialogue(boiteRef, { actif: true, onEchap: fermer });

  const { vue, originalUrl, cadre, cadreConnu, correction } = element;
  const nature = vue?.nature;
  const sansImage = nature === "note" || nature === "memo";
  const texte = useMemo(() => texteNu(vue?.texteHtml), [vue?.texteHtml]);
  const recadree = vue?.apercuUrl ?? null;
  // Le choix se voit tout de suite, avant même d'être appliqué.
  const entiere = correction?.vers === "oeuvre" && correction.cadre !== "auto" ? !correction.cadre : !cadre;
  // Texte : la photo complète est plus utile qu'une vignette pour vérifier.
  const image = (entiere || nature === "texte" ? originalUrl ?? recadree : recadree ?? originalUrl) ?? element.vignette;
  // Une photo à l'abri : on peut revenir sur ce que l'automatisme en a fait.
  const corrigible = !sansImage && !!vue && element.etat !== "ecriture" && element.etat !== "echec";
  const action = "h-11 px-4 rounded-full bg-white/[0.12] text-white text-sm flex items-center gap-2 active:bg-white/25 disabled:opacity-50 transition-colors";

  return (
    <div ref={boiteRef} role="dialog" aria-modal="true" aria-label={`${libelleNature(element)}, ${libelleEtat(element, horsLigne)}`} tabIndex={-1} className="absolute inset-0 z-20 bg-[#0a0a0a] outline-none flex flex-col landscape:flex-row"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }}
    >
      {!sansImage && (
        <div className="relative flex-1 min-h-0 min-w-0 flex items-center justify-center p-4">
          {image
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={image} alt={libelleNature(element)} className={cn("min-w-0 min-h-0 max-w-full max-h-full object-contain transition-opacity", correction && "opacity-60")} />
            : <ImageIcon size={32} className="text-white/40" strokeWidth={1.5} />}
        </div>
      )}
      <div
        className={cn("flex flex-col gap-3 px-4 pt-2 min-h-0", sansImage ? "flex-1 justify-end w-full max-w-xl mx-auto" : "max-h-[55%] landscape:max-h-none landscape:w-[42%] landscape:max-w-md landscape:justify-end landscape:pt-4")}
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      >
        {texte && (
          <div className="min-h-0 overflow-y-auto rounded-2xl bg-white/[0.08] px-4 py-3.5">
            <p className="text-[15px] leading-relaxed text-white/90 whitespace-pre-line select-text">{texte}</p>
          </div>
        )}
        {nature === "memo" && vue?.sonUrl && (
          <div className="rounded-2xl bg-white/[0.08] px-4 py-3.5"><AudioPlayer src={vue.sonUrl} durationSec={vue.dureeSec ?? null} /></div>
        )}
        {corrigible && (
          <div className="flex flex-col items-center gap-3 flex-shrink-0">
            {nature === "oeuvre" && cadreConnu && (
              <div role="group" aria-label="Cadrage gardé" className="flex p-0.5 rounded-full bg-white/[0.12]">
                {[false, true].map((e) => (
                  <button key={String(e)} type="button" aria-pressed={entiere === e} disabled={!!correction}
                    onClick={() => { if (e !== entiere) onCorriger({ vers: "oeuvre", cadre: e ? null : cadreConnu }); }}
                    className={cn("h-11 px-5 rounded-full text-sm transition-colors", entiere === e ? "bg-white text-black font-medium" : "text-white/80")}>
                    {e ? "Entière" : "Recadrée"}
                  </button>
                ))}
              </div>
            )}
            <div className="flex flex-wrap justify-center gap-2">
              {nature === "oeuvre" && (
                <button type="button" onClick={onRecadrer} disabled={!!correction} className={action}><Crop size={16} strokeWidth={1.9} /> Ajuster le cadre</button>
              )}
              {nature !== "texte" && (
                <button type="button" onClick={() => onCorriger({ vers: "texte" })} disabled={!!correction} className={action}><ScanText size={16} strokeWidth={1.9} /> C&apos;est un texte</button>
              )}
              {nature !== "oeuvre" && (
                <button type="button" onClick={() => onCorriger({ vers: "oeuvre", cadre: "auto" })} disabled={!!correction} className={action}><ImageIcon size={16} strokeWidth={1.9} /> C&apos;est une œuvre</button>
              )}
            </div>
            {element.refus && <p role="alert" className="text-[13px] leading-snug text-white text-center rounded-xl bg-white/[0.12] px-3.5 py-2.5">{element.refus}</p>}
          </div>
        )}
        <div className="flex items-center gap-3 flex-shrink-0">
          <div className="flex-1 min-w-0 flex items-start gap-2.5">
            {texte ? <FileText size={16} strokeWidth={1.75} className="mt-0.5 text-white/60 flex-shrink-0" /> : <ImageIcon size={16} strokeWidth={1.75} className="mt-0.5 text-white/60 flex-shrink-0" />}
            <div className="min-w-0">
              <p className="text-sm text-white/90">{libelleNature(element)} <span className="text-white/60">· {new Date(element.prisLe).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span></p>
              <p role="status" className={cn("text-xs leading-snug mt-0.5", element.etat === "echec" || element.etat === "refusee" ? "text-red-300" : "text-white/60")}>
                {libelleEtat(element, horsLigne)}{vue?.erreur ? ` — ${vue.erreur}` : ""}
              </p>
            </div>
          </div>
          {onReessayer && (
            <button type="button" onClick={onReessayer} className="h-12 px-4 rounded-full bg-red-500 text-white text-sm font-medium flex items-center gap-2 flex-shrink-0"><RefreshCw size={15} strokeWidth={2.2} /> Réessayer</button>
          )}
          <button type="button" onClick={fermer} aria-label="Revenir à l'appareil photo" className="w-12 h-12 rounded-full bg-white/15 text-white flex items-center justify-center flex-shrink-0"><X size={20} strokeWidth={2} /></button>
        </div>
      </div>
    </div>
  );
}
