"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Crop, Image as ImageIcon, ImageOff, Loader2, ScanText, X } from "lucide-react";
import { useBackToClose } from "@/hooks/useBackToClose";
import { cleOriginalCapture, estContenuCapture } from "@/lib/capture/types";
import { loadImageForCanvas } from "@/lib/image/loadForCanvas";
import { getImageUrl } from "@/lib/storage/urls";
import { tileKey } from "@/lib/visits/bentoSpans";
import type { BentoTile } from "@/lib/visits/bentoTypes";
import { notifyVisitTileReplaced } from "@/lib/visits/events";
import { convertirTuile, CorrectionRefusee, enBlob, etatOriginal, lireOuRefuser, messageDe } from "./corrections";
import { RecadrageModal } from "./RecadrageModal";
import { useDialogue } from "./useDialogue";

// Revenir sur ce que l'appareil photo a décidé tout seul : recadrer autrement,
// lire le texte d'une photo restée photo, ou retrouver la photo d'un texte lu.

/**
 * Ce qui est possible sur cette tuile. Le carnet ne dit ni qui a pris une
 * photo, ni si une note en vient : on le demande, pour ne proposer que ce qui
 * marchera. `refus` : motif, à la place des boutons.
 */
function usePossibles(tile: BentoTile, captee: boolean): { photo: boolean; refus: string | null } {
  const { type, id } = tile.content as { type: string; id: string };
  const [photo, setPhoto] = useState(false);
  const [refus, setRefus] = useState<string | null>(null);
  useEffect(() => {
    let vivant = true;
    if (type === "image") {
      // Sans réponse (réseau), on ne retire rien : l'action, elle, expliquera.
      etatOriginal(id).catch((err) => { if (vivant && err instanceof CorrectionRefusee) setRefus(err.message); });
    } else if (type === "note" && captee) {
      // Une note tapée n'a pas de photo ; un texte lu en a toujours une.
      const sonde = new Image();
      sonde.onload = () => { if (vivant) setPhoto(true); };
      sonde.src = getImageUrl(cleOriginalCapture(id.replace(/^cap_/, "")));
    }
    return () => { vivant = false; };
  }, [type, id, captee]);
  return { photo, refus };
}

export function ActionsPhoto({ visitId, tile, onRemplacee }: { visitId: string; tile: BentoTile; onRemplacee: () => void }) {
  const [recadrage, setRecadrage] = useState(false);
  const [origine, setOrigine] = useState(false);
  const [occupe, setOccupe] = useState<"lecture" | "photo" | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  // Réglages refermés pendant la lecture : la conversion se termine quand même
  // (la tuile change sous les yeux), mais on ne referme pas ce qui s'est ouvert
  // entre-temps.
  const vivant = useRef(true);
  useEffect(() => { vivant.current = true; return () => { vivant.current = false; }; }, []);

  const { content } = tile;
  const captee = estContenuCapture(content.id);
  const idCapture = content.id.replace(/^cap_/, "");
  const { photo, refus } = usePossibles(tile, captee);

  const convertir = async (corps: { vers: "image" } | { vers: "note"; html: string }) => {
    await convertirTuile(visitId, idCapture, corps);
    if (vivant.current) onRemplacee();
  };

  const mener = async (quoi: "lecture" | "photo", fn: () => Promise<void>) => {
    if (occupe) return;
    setOccupe(quoi);
    setErreur(null);
    try { await fn(); } catch (err) { if (vivant.current) setErreur(messageDe(err)); }
    if (vivant.current) setOccupe(null);
  };

  const lire = () => mener("lecture", async () => {
    // Toujours depuis l'original : le recadrage a pu couper une ligne.
    const { originalKey } = await etatOriginal(content.id);
    const texte = await lireOuRefuser(await enBlob(await loadImageForCanvas(originalKey), 2400));
    await convertir({ vers: "note", html: texte.html });
  });

  const bouton = "min-h-11 px-3.5 rounded-xl text-[13px] flex items-center gap-2 bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50 transition-colors";

  if (content.type === "note" ? !photo : content.type !== "image") return null;
  if (refus) return <p className="text-xs text-[var(--text-secondary)] leading-snug">{refus}</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {content.type === "image" && (
          <button type="button" onClick={() => setRecadrage(true)} disabled={!!occupe} className={bouton}><Crop size={15} strokeWidth={1.9} /> Recadrer</button>
        )}
        {content.type === "image" && captee && (
          <button type="button" onClick={lire} disabled={!!occupe} className={bouton}>
            {occupe === "lecture" ? <Loader2 size={15} className="animate-spin" /> : <ScanText size={15} strokeWidth={1.9} />}
            {occupe === "lecture" ? "Lecture…" : "Lire le texte"}
          </button>
        )}
        {content.type === "note" && (
          <>
            <button type="button" onClick={() => setOrigine(true)} disabled={!!occupe} className={bouton}><ImageIcon size={15} strokeWidth={1.9} /> Voir la photo d&apos;origine</button>
            <button type="button" onClick={() => mener("photo", () => convertir({ vers: "image" }))} disabled={!!occupe} className={bouton}>
              {occupe === "photo" ? <Loader2 size={15} className="animate-spin" /> : <ImageIcon size={15} strokeWidth={1.9} />} Remplacer par la photo
            </button>
          </>
        )}
      </div>
      {erreur && <p role="alert" className="text-xs text-red-400 leading-snug">{erreur}</p>}

      {recadrage && content.type === "image" && (
        <RecadrageModal
          inspirationId={content.id}
          titre={content.title}
          onClose={() => setRecadrage(false)}
          onSaved={(r) => {
            setRecadrage(false);
            notifyVisitTileReplaced({ visitId, ancienneCle: tileKey(tile), tile: { ...tile, content: { ...content, ...r } } });
          }}
        />
      )}
      {origine && <PhotoOrigine captureId={idCapture} onClose={() => setOrigine(false)} />}
    </div>
  );
}

/** Photo complète d'un cartel ou panneau lu — pour vérifier un mot. */
function PhotoOrigine({ captureId, onClose }: { captureId: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [absente, setAbsente] = useState(false);
  const [zoom, setZoom] = useState(false);
  const fermer = useCallback(() => onClose(), [onClose]);
  useBackToClose(true, fermer);
  useDialogue(ref, { actif: true, onEchap: fermer });
  return createPortal(
    <div ref={ref} role="dialog" aria-modal="true" aria-label="Photo d'origine" tabIndex={-1} className="fixed inset-0 z-[95] bg-[#0a0a0a] outline-none">
      <div className="absolute inset-0 overflow-auto flex">
        {absente ? (
          <p role="alert" className="m-auto px-8 text-sm text-white/75 text-center flex flex-col items-center gap-3"><ImageOff size={26} strokeWidth={1.5} /> La photo d&apos;origine n&apos;a pas pu être chargée.</p>
        ) : (
          <button type="button" onClick={() => setZoom((z) => !z)} aria-label={zoom ? "Ajuster à l'écran" : "Agrandir"} className={zoom ? "m-auto w-[250%] flex-shrink-0 cursor-zoom-out" : "m-auto w-full h-full p-3 cursor-zoom-in"}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={getImageUrl(cleOriginalCapture(captureId))} alt="Photo d'origine du texte" onError={() => setAbsente(true)} className={zoom ? "w-full" : "w-full h-full object-contain"} />
          </button>
        )}
      </div>
      <button type="button" onClick={fermer} aria-label="Fermer" className="absolute right-3 w-12 h-12 rounded-full bg-black/60 text-white flex items-center justify-center" style={{ top: "calc(0.75rem + env(safe-area-inset-top))" }}><X size={20} strokeWidth={2} /></button>
    </div>,
    document.body,
  );
}
