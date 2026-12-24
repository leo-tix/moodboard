"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useKeyboardSafeViewport } from "@/components/visits/useKeyboardSafeViewport";
import { useOccupe } from "@/lib/offline/occupe";
import { useDialogue } from "./useDialogue";

const echapper = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const enHtml = (t: string) =>
  t.trim().split(/\n{2,}/).map((p) => `<p>${echapper(p).replace(/\n/g, "<br>")}</p>`).join("");

/** Note au vol, sans quitter l'appareil photo. Le brouillon est gardé à chaque
 *  frappe : app tuée en pleine phrase, on la retrouve à la réouverture. */
export function NoteRapide({ cleBrouillon, onClose, onEnregistrer }: {
  cleBrouillon: string;
  onClose: () => void;
  /** Doit rejeter si la note n'a pas pu être gardée sur l'appareil. */
  onEnregistrer: (html: string, prisLe: number) => Promise<unknown>;
}) {
  const cle = `mb-note-rapide:${cleBrouillon}`;
  const boiteRef = useRef<HTMLDivElement>(null);
  const [texte, setTexte] = useState(() => { try { return localStorage.getItem(cle) ?? ""; } catch { return ""; } });
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [ouverteLe] = useState(() => Date.now());
  const vp = useKeyboardSafeViewport();
  const fermer = useCallback(() => onClose(), [onClose]);
  useBackToClose(true, fermer);
  useOccupe("note");
  useDialogue(boiteRef, { actif: true, onEchap: fermer });

  useEffect(() => {
    try { if (texte) localStorage.setItem(cle, texte); else localStorage.removeItem(cle); } catch { /* confort seulement */ }
  }, [cle, texte]);

  const enregistrer = async () => {
    if (!texte.trim() || envoi) return;
    setEnvoi(true);
    setErreur(null);
    try {
      await onEnregistrer(enHtml(texte), ouverteLe);
      try { localStorage.removeItem(cle); } catch { /* idem */ }
      onClose();
    } catch (err) {
      setErreur(err instanceof Error ? err.message : "Note non enregistrée sur l'appareil. Ton texte est toujours là.");
      setEnvoi(false);
    }
  };

  return (
    <div ref={boiteRef} role="dialog" aria-modal="true" aria-label="Note rapide" tabIndex={-1} className="absolute inset-0 z-20 outline-none">
      <div className="absolute inset-0 bg-black/70" onClick={fermer} />
      <div
        className="absolute inset-x-3 md:inset-x-0 md:mx-auto md:max-w-md rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-2xl flex flex-col overflow-hidden"
        style={{ top: vp ? `calc(${vp.top + 12}px + env(safe-area-inset-top))` : "18%" }}
      >
        <div className="flex items-center justify-between pl-4 pr-1.5 h-12">
          <p className="text-sm font-medium text-[var(--text-primary)]">Note rapide</p>
          <button type="button" onClick={fermer} aria-label="Fermer, le brouillon est gardé" className="w-11 h-11 flex items-center justify-center text-[var(--text-secondary)]"><X size={18} strokeWidth={2} /></button>
        </div>
        <textarea
          autoFocus
          value={texte}
          onChange={(e) => setTexte(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void enregistrer(); } }}
          rows={5}
          placeholder="Une impression, un détail à retenir…"
          aria-label="Texte de la note"
          style={{ outline: "none" }}
          className="mx-4 bg-transparent text-base leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none resize-none"
        />
        {erreur && <p role="alert" className="mx-4 mt-2 rounded-lg bg-red-500/15 border border-red-400/40 px-3 py-2 text-xs text-red-300">{erreur}</p>}
        <div className="p-3">
          <button type="button" onClick={enregistrer} disabled={!texte.trim() || envoi} className="w-full h-11 rounded-full bg-[var(--text-primary)] text-[var(--bg-base)] text-sm font-medium disabled:opacity-35">
            Ajouter au carnet
          </button>
        </div>
      </div>
    </div>
  );
}
