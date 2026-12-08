"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Landmark, Search, Trash2, X, Loader2 } from "lucide-react";
import { getImageUrl, getThumbnailUrl } from "@/lib/storage/urls";
import { useBackToClose } from "@/hooks/useBackToClose";

export interface VisitCard {
  id: string;
  place: string;
  exhibition: string | null;
  visitDate: string;
  notes: string | null;
  count: number;
  coverKey: string | null;
  /** Vignette de la couverture (dérivée côté serveur), null si inconnue. */
  coverThumbKey?: string | null;
  thumbnails: string[];
}

// Groupe les visites par année pour une lecture chronologique type carnet
function groupByYear(visits: VisitCard[]): [string, VisitCard[]][] {
  const map = new Map<string, VisitCard[]>();
  for (const v of visits) {
    const year = new Date(v.visitDate).getFullYear().toString();
    if (!map.has(year)) map.set(year, []);
    map.get(year)!.push(v);
  }
  return Array.from(map.entries());
}

// Recherche insensible à la casse ET aux accents (« musee » trouve « Musée »).
const normalize = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function VisitsClient({ initialVisits }: { initialVisits: VisitCard[] }) {
  const [visits, setVisits] = useState(initialVisits);
  const [query, setQuery] = useState("");
  const [pendingDelete, setPendingDelete] = useState<VisitCard | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // La liste est chargée EN ENTIER côté serveur (pas de pagination) : un
  // filtre client suffit (audit 2026-12-08 — aucune recherche jusqu'ici).
  const filtered = useMemo(() => {
    const q = normalize(query.trim());
    if (!q) return visits;
    return visits.filter((v) => normalize(`${v.place} ${v.exhibition ?? ""}`).includes(q));
  }, [visits, query]);
  const groups = useMemo(() => groupByYear(filtered), [filtered]);

  // Suppression : confirmation dans l'interface (plus de confirm() natif,
  // bloquant et hors charte) et échec VISIBLE — avant, l'erreur réseau était
  // avalée et la carte disparaissait alors que la visite existait toujours
  // (audit 2026-12-08). On ne retire la carte qu'une fois la suppression
  // confirmée par le serveur.
  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/visits/${target.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      setVisits((prev) => prev.filter((v) => v.id !== target.id));
      setPendingDelete(null);
    } catch {
      setPendingDelete(null);
      setError(
        typeof navigator !== "undefined" && navigator.onLine === false
          ? "Hors ligne — la visite n'a pas été supprimée."
          : "La suppression a échoué. Réessaie dans un instant.",
      );
    } finally {
      setDeleting(false);
    }
  };

  if (visits.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center gap-3">
        <Landmark size={32} strokeWidth={1.25} className="text-[var(--text-tertiary)] opacity-60" aria-hidden />
        <p className="text-[var(--text-tertiary)] text-sm max-w-sm">
          Aucune visite pour l&apos;instant. Crée ton premier carnet avec
          «&nbsp;Nouvelle visite&nbsp;», en haut à droite — tu pourras y ajouter
          photos, notes et mémos vocaux pendant la visite.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="relative max-w-sm">
        <Search size={14} strokeWidth={2} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] pointer-events-none" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Rechercher un lieu, une expo…"
          aria-label="Rechercher une visite par lieu ou exposition"
          className="w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-sm rounded-md pl-8 pr-3 py-2 focus:outline-none focus:border-[var(--border-default)] transition-colors placeholder:text-[var(--text-tertiary)]"
        />
      </div>

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-400">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Fermer le message" className="w-7 h-7 flex items-center justify-center shrink-0 hover:text-red-300">
            <X size={14} strokeWidth={2} />
          </button>
        </div>
      )}

      {filtered.length === 0 ? (
        <p className="py-12 text-center text-sm text-[var(--text-tertiary)]">
          Aucune visite ne correspond à «&nbsp;{query.trim()}&nbsp;».
        </p>
      ) : (
        <div className="space-y-10">
          {groups.map(([year, yearVisits]) => (
            <section key={year}>
              <h2 className="font-serif text-2xl md:text-3xl font-semibold text-[var(--text-primary)] tracking-tight mb-4">
                {year}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {yearVisits.map((v) => (
                  <VisitCardView key={v.id} visit={v} onDelete={setPendingDelete} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {pendingDelete && (
        <ConfirmDeleteDialog
          visit={pendingDelete}
          busy={deleting}
          onCancel={() => !deleting && setPendingDelete(null)}
          onConfirm={confirmDelete}
        />
      )}
    </div>
  );
}

function ConfirmDeleteDialog({
  visit,
  busy,
  onCancel,
  onConfirm,
}: {
  visit: VisitCard;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  useEffect(() => { onCancelRef.current = onCancel; });
  useBackToClose(true, onCancel);

  // Focus sur « Annuler » (action sûre par défaut) + Échap, une seule fois.
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancelRef.current(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const title = visit.exhibition || visit.place;
  if (typeof document === "undefined") return null;
  return createPortal(
    <>
      <div className="fixed inset-0 bg-black/60 z-[80]" onClick={onCancel} />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="visit-delete-title"
        aria-describedby="visit-delete-desc"
        className="fixed z-[81] top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[calc(100vw-2rem)] max-w-sm bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-2xl shadow-2xl p-5 space-y-4"
      >
        <div className="space-y-1.5">
          <p id="visit-delete-title" className="text-sm font-medium text-[var(--text-primary)]">
            Supprimer «&nbsp;{title}&nbsp;» ?
          </p>
          <p id="visit-delete-desc" className="text-xs text-[var(--text-tertiary)]">
            Le carnet (notes, mémos, tuiles) sera supprimé définitivement. Les
            images restent dans ta bibliothèque, simplement détachées.
          </p>
        </div>
        <div className="flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-3.5 py-2 text-sm rounded-md border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors"
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="flex items-center gap-1.5 px-3.5 py-2 text-sm rounded-md bg-red-500 text-white hover:bg-red-600 disabled:opacity-60 transition-colors"
          >
            {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Trash2 size={14} strokeWidth={2} aria-hidden />}
            Supprimer
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}

function VisitCardView({
  visit,
  onDelete,
}: {
  visit: VisitCard;
  onDelete: (visit: VisitCard) => void;
}) {
  const date = new Date(visit.visitDate).toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "long",
  });
  const title = visit.exhibition || visit.place;

  return (
    // Carte = conteneur relatif ; le lien couvre la carte et le bouton
    // supprimer est son FRÈRE, plus son descendant : un <button> dans un <a>
    // est du HTML invalide (lecteurs d'écran, clic clavier aléatoire — audit
    // 2026-12-08).
    <div className="group relative rounded-lg border border-[var(--border-subtle)] overflow-hidden bg-[var(--bg-elevated)] hover:border-[var(--border-default)] focus-within:border-[var(--border-default)] transition-colors">
      <Link
        href={`/visites/${visit.id}`}
        className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary)] focus-visible:ring-inset rounded-lg"
      >
        {/* Couverture choisie dans la visite si elle existe, sinon mosaïque 2×2
            des premières images (repli d'origine). */}
        {visit.coverKey ? (
          <div className="aspect-video bg-[var(--bg-base)]">
            <CoverImg coverKey={visit.coverKey} thumbKey={visit.coverThumbKey ?? null} />
          </div>
        ) : (
          <div className="aspect-video grid grid-cols-2 grid-rows-2 gap-px bg-[var(--bg-base)]">
            {Array.from({ length: 4 }).map((_, i) => {
              const key = visit.thumbnails[i];
              return key ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={i}
                  src={getThumbnailUrl(key)}
                  alt=""
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div key={i} className="w-full h-full bg-[var(--bg-surface)]" />
              );
            })}
          </div>
        )}

        {/* Info — pr-10 : place réservée au bouton supprimer superposé */}
        <div className="px-3 py-2.5 pr-10 min-w-0">
          {visit.exhibition ? (
            <>
              <p className="font-serif text-base text-[var(--text-primary)] truncate leading-tight">
                {visit.exhibition}
              </p>
              <p className="text-xs text-[var(--text-secondary)] truncate mt-0.5">{visit.place}</p>
            </>
          ) : (
            <p className="font-serif text-base text-[var(--text-primary)] truncate leading-tight">
              {visit.place}
            </p>
          )}
          <p className="text-[10px] text-[var(--text-tertiary)] mt-1">
            {date} · {visit.count} image{visit.count !== 1 ? "s" : ""}
          </p>
        </div>
      </Link>
      <button
        type="button"
        onClick={() => onDelete(visit)}
        aria-label={`Supprimer la visite « ${title} »`}
        title="Supprimer la visite"
        className="absolute bottom-2 right-1.5 w-8 h-8 pointer-coarse:w-10 pointer-coarse:h-10 flex items-center justify-center rounded-md text-[var(--text-tertiary)] hover:text-red-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 transition-all"
      >
        <Trash2 size={14} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}

// Vignette de couverture, avec repli sur l'image pleine si la vignette dérivée
// n'existe pas (clé importée par un ancien pipeline).
function CoverImg({ coverKey, thumbKey }: { coverKey: string; thumbKey: string | null }) {
  const [useFull, setUseFull] = useState(!thumbKey);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={useFull || !thumbKey ? getImageUrl(coverKey) : getThumbnailUrl(thumbKey)}
      alt=""
      loading="lazy"
      onError={() => { if (!useFull) setUseFull(true); }}
      className="w-full h-full object-cover"
    />
  );
}
