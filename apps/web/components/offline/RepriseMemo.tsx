"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, Mic } from "lucide-react";
import { AudioPlayer } from "@/components/visits/AudioPlayer";
import { delaiEnvoi, fetchAvecDelai, lireReponse } from "@/lib/offline/http";
import { appendLocalBlock } from "@/lib/offline/localVisits";
import { libererMemo, useInterrompus, type MemoInterrompu } from "@/lib/offline/memos";
import { enqueueCapture } from "@/lib/offline/outbox";
import { notifyVisitTilesDirty } from "@/lib/visits/events";

const nomDe = (m: MemoInterrompu) => `memo-${m.debut}.${m.mime.split(";")[0].split("/")[1] || "webm"}`;

/** Range un mémo interrompu là où il devait aller, à l'heure où il a été dicté. */
async function reprendre(m: MemoInterrompu): Promise<void> {
  const { blob, cible, dureeSec: durationSec, id: captureId, debut: prisLe } = m;
  const filename = nomDe(m);
  if ("visitId" in cible) {
    await enqueueCapture({ kind: "memo", visitId: cible.visitId, blob, filename, durationSec, captureId, prisLe });
    notifyVisitTilesDirty(cible.visitId);
  } else if ("localVisitId" in cible) {
    const v = await appendLocalBlock(cible.localVisitId, { type: "memo", blob, filename, durationSec, captureId, prisLe });
    if (!v) throw new Error("Cette visite n'est plus sur l'appareil.");
  } else {
    const fd = new FormData();
    fd.append("file", blob, filename);
    fd.append("durationSec", String(durationSec));
    await lireReponse(await fetchAvecDelai(cible.envoi, { method: "POST", body: fd }, delaiEnvoi(blob.size)), "Envoi du mémo");
  }
  await libererMemo(blob);
}

const duree = (s: number) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")}`);

/** Mémo coupé par la fermeture de l'app : proposé au retour, sur toute page. */
export function RepriseMemo() {
  const memo = useInterrompus()[0];
  const url = useMemo(() => (memo ? URL.createObjectURL(memo.blob) : null), [memo]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const [occupe, setOccupe] = useState(false);
  const [erreur, setErreur] = useState<{ id: string; message: string } | null>(null);
  if (!memo || !url) return null;

  const agir = async (fn: () => Promise<void>) => {
    setOccupe(true);
    setErreur(null);
    try { await fn(); }
    catch (e) { setErreur({ id: memo.id, message: `${e instanceof Error ? e.message : "Échec"} Le mémo reste gardé ici.` }); }
    finally { setOccupe(false); }
  };
  const jeter = () => {
    if (window.confirm(`Supprimer ce mémo de ${duree(memo.dureeSec)} ? Il n'est enregistré nulle part ailleurs.`)) void agir(() => libererMemo(memo.blob));
  };

  return (
    <section
      aria-label="Mémo vocal interrompu"
      className="fixed inset-x-4 z-[66] top-[calc(4rem+env(safe-area-inset-top))] md:left-auto md:right-6 md:w-96 rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] p-3.5 shadow-xl"
    >
      <p role="status" className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
        <Mic size={15} strokeWidth={2} className="shrink-0 text-[var(--text-secondary)]" aria-hidden />
        Mémo de {duree(memo.dureeSec)} retrouvé
      </p>
      <p className="mt-1 mb-2.5 text-[13px] leading-snug text-[var(--text-secondary)]">
        L&apos;app s&apos;est fermée pendant l&apos;enregistrement, le {new Date(memo.debut).toLocaleString("fr-FR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}.
      </p>
      <AudioPlayer src={url} durationSec={memo.dureeSec} />
      {erreur?.id === memo.id && <p role="alert" className="mt-2 text-[13px] leading-snug text-red-400">{erreur.message}</p>}
      <div className="mt-2.5 flex gap-2">
        <button type="button" disabled={occupe} onClick={jeter} className="min-h-11 px-3.5 rounded-lg text-[13px] text-[var(--text-secondary)] border border-[var(--border-default)] disabled:opacity-50">
          Supprimer
        </button>
        <button type="button" disabled={occupe} onClick={() => void agir(() => reprendre(memo))} className="flex-1 min-h-11 flex items-center justify-center gap-2 rounded-lg text-[13px] font-medium bg-[var(--text-primary)] text-[var(--bg-base)] disabled:opacity-50">
          {occupe && <Loader2 size={14} strokeWidth={2} className="animate-spin" aria-hidden />}
          {"envoi" in memo.cible ? "Ajouter à la planche" : "Ajouter au carnet"}
        </button>
      </div>
    </section>
  );
}
