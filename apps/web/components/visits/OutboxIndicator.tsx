"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { RotateCw, Trash2 } from "lucide-react";
import { discardOutboxItem, estBloque, retryOutbox } from "@/lib/offline/outbox";
import { useModifs, useOutbox } from "@/lib/offline/useOutbox";

// Pastille d'état de la file hors ligne. Ne s'affiche que s'il reste quelque
// chose à envoyer pour cette visite : captures, ou modifications qui tardent.
// - hors ligne         → "N en attente"
// - en ligne, refusées → "N en échec" + réessayer ; un tap déplie le motif et
//                        permet d'ABANDONNER les captures bloquées
// - session expirée    → « Reconnecte-toi », avec le lien
// - en ligne, sinon    → "Envoi… (N)"
//
// PLACEMENT (audit 2026-12-08) : sur mobile, à DROITE du FAB et à sa hauteur,
// largeur bornée à la moitié d'écran moins le demi-FAB. Elle était ancrée
// au-dessus du FAB, exactement là où s'ouvre son menu (galerie / micro /
// appareil photo) : à 375 px, le menu la recouvrait.
export function OutboxIndicator({ visitId }: { visitId: string }) {
  const { items, count: captures, online, sessionExpiree } = useOutbox(visitId);
  const modifs = useModifs(visitId);
  // Une modification part en une seconde : n'en parler que si elle tarde.
  const retenues = modifs.filter((m) => !online || m.lastError);
  const count = captures + retenues.length;
  const [detail, setDetail] = useState(false);
  const [relance, setRelance] = useState(false);
  const bloques = items.filter(estBloque);
  const enErreur = items.some((i) => i.lastError) || retenues.some((m) => m.lastError);

  let label: string;
  if (!online) label = `${count} en attente`;
  else if (sessionExpiree) label = "Reconnecte-toi";
  else if (bloques.length > 0) label = `${bloques.length} en échec`;
  else label = `Envoi… (${count})`;

  const motifs = Array.from(new Set([...items, ...retenues].map((i) => i.lastError).filter((m): m is string => !!m)));

  const reessayer = async () => {
    setRelance(true);
    try { await retryOutbox(visitId); } finally { setRelance(false); }
  };

  const abandonner = async () => {
    const n = bloques.length;
    const ok = window.confirm(
      `Abandonner ${n} capture${n > 1 ? "s" : ""} refusée${n > 1 ? "s" : ""} par le serveur ?\n\n` +
      `${n > 1 ? "Elles seront supprimées" : "Elle sera supprimée"} de ce téléphone et ne ${n > 1 ? "seront" : "sera"} jamais ${n > 1 ? "envoyées" : "envoyée"}. Cette action est définitive.`,
    );
    if (!ok) return;
    for (const i of bloques) await discardOutboxItem(i.id);
    setDetail(false);
  };

  return (
    <AnimatePresence>
      {count > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ type: "tween", duration: 0.18, ease: [0.2, 0, 0, 1] }}
          className="fixed right-4 md:right-6 z-[64] flex flex-col items-end gap-1.5 bottom-[calc(5.375rem+env(safe-area-inset-bottom))] md:bottom-[calc(1.5rem+env(safe-area-inset-bottom))] max-w-[calc(50vw-3.25rem)] md:max-w-xs"
        >
          {detail && motifs.length > 0 && (
            <div className="w-64 max-w-[calc(100vw-2rem)] rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl p-2.5 space-y-2 text-xs">
              <ul className="space-y-1 text-red-400">
                {motifs.slice(0, 3).map((m) => <li key={m} className="leading-snug">{m}</li>)}
              </ul>
              {sessionExpiree && (
                <p className="leading-snug text-[var(--text-secondary)]">
                  Tout est gardé sur ce téléphone.{" "}
                  <a href={`/login?callbackUrl=${encodeURIComponent(`/visites/${visitId}`)}`} className="underline text-[var(--text-primary)]">Se reconnecter</a>
                </p>
              )}
              {bloques.length > 0 && (
                <button
                  type="button"
                  onClick={() => void abandonner()}
                  className="flex items-center gap-1.5 text-[var(--text-tertiary)] hover:text-red-400"
                >
                  <Trash2 size={12} strokeWidth={2} />
                  Abandonner {bloques.length > 1 ? `les ${bloques.length} captures bloquées` : "la capture bloquée"}
                </button>
              )}
            </div>
          )}
          <div className="flex items-center gap-2 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-xl px-3 py-1.5 text-xs text-[var(--text-secondary)] min-w-0 max-w-full">
            <span
              className={
                !online
                  ? "w-2 h-2 shrink-0 rounded-full bg-[var(--text-tertiary)]"
                  : bloques.length > 0
                    ? "w-2 h-2 shrink-0 rounded-full bg-red-400"
                    : "w-2 h-2 shrink-0 rounded-full bg-amber-400 animate-pulse"
              }
            />
            {motifs.length > 0 ? (
              <button
                type="button"
                onClick={() => setDetail((d) => !d)}
                aria-expanded={detail}
                className="truncate hover:text-[var(--text-primary)]"
                title="Voir le motif"
              >
                {label}
              </button>
            ) : (
              <span className="truncate">{label}</span>
            )}
            {online && enErreur && (
              <button
                type="button"
                onClick={() => void reessayer()}
                disabled={relance}
                aria-label="Réessayer l'envoi"
                title="Réessayer l'envoi"
                className="ml-0.5 shrink-0 text-[var(--text-primary)] hover:opacity-80 flex items-center disabled:opacity-50"
              >
                <RotateCw size={13} strokeWidth={2} className={relance ? "animate-spin" : undefined} />
              </button>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
