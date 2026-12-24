"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Pencil } from "lucide-react";
import { PlaceAutocomplete, type PlaceGeo } from "@/components/visits/PlaceAutocomplete";
import { useCompteImages } from "@/components/visits/compteImages";
import { cn } from "@/lib/utils";

interface VisitHeaderEditableProps {
  visitId: string;
  place: string;
  exhibition: string | null;
  visitDate: string; // ISO
  imageCount: number;
  /** "cover" = texte blanc superposé sur la photo de couverture (Phase 5,
   *  demande utilisateur : remonter les infos sur la cover, plus de doublon). */
  variant?: "default" | "cover";
}

// Titre / exposition / date de la visite, éditables inline au clic — relevé à
// l'audit UI/UX : l'API PATCH /api/visits/[id] existait mais AUCUNE UI ne
// permettait de renommer une visite ou corriger sa date après création.
export function VisitHeaderEditable({ visitId, place, exhibition, visitDate, imageCount, variant = "default" }: VisitHeaderEditableProps) {
  const router = useRouter();
  const nbImages = useCompteImages(visitId, imageCount);
  const onCover = variant === "cover";
  const [editingField, setEditingField] = useState<"place" | "exhibition" | "date" | null>(null);
  const [localPlace, setLocalPlace] = useState(place);
  const [localExhibition, setLocalExhibition] = useState(exhibition ?? "");
  const [localDate, setLocalDate] = useState(visitDate.slice(0, 10));
  const [error, setError] = useState<string | null>(null);
  // Champ en cours d'édition, lu par les handlers différés (blur) : évite une
  // double sauvegarde (Entrée PUIS blur au démontage) ou une sauvegarde après
  // Échap.
  const editingRef = useRef(editingField);
  useEffect(() => { editingRef.current = editingField; }, [editingField]);

  // Message d'erreur éphémère.
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(null), 5000);
    return () => window.clearTimeout(t);
  }, [error]);

  // Audit 2026-12-08 : les échecs étaient avalés (.catch(() => {})) — la
  // modification semblait prise puis disparaissait au rafraîchissement. On
  // affiche désormais l'erreur ; l'affichage repart des valeurs serveur.
  const patch = async (data: Record<string, unknown>) => {
    setError(null);
    try {
      const res = await fetch(`/api/visits/${visitId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error();
    } catch {
      setError(
        typeof navigator !== "undefined" && navigator.onLine === false
          ? "Hors ligne — modification non enregistrée."
          : "Échec de l'enregistrement. Réessaie.",
      );
      // Réaligne les champs locaux sur les valeurs serveur.
      setLocalPlace(place);
      setLocalExhibition(exhibition ?? "");
      setLocalDate(visitDate.slice(0, 10));
    }
    router.refresh();
  };

  // `geo` renseigné = l'utilisateur a choisi une suggestion de la carte : on
  // enregistre aussi les coordonnées, ce qui rend la mini-carte de la visite
  // corrigeable APRÈS création (auparavant l'édition n'offrait qu'un champ
  // texte libre, sans suggestions ni lat/lon — retour utilisateur 2026-08-05).
  const savePlace = (geo?: PlaceGeo | null) => {
    if (editingRef.current !== "place") return;
    editingRef.current = null;
    setEditingField(null);
    const v = localPlace.trim();
    if (!v) { setLocalPlace(place); return; }
    if (geo) {
      patch({ place: v, latitude: geo.latitude, longitude: geo.longitude, address: geo.address });
      return;
    }
    if (v === place) { setLocalPlace(place); return; }
    patch({ place: v });
  };

  const cancelPlace = () => {
    editingRef.current = null;
    setLocalPlace(place);
    setEditingField(null);
  };

  const saveExhibition = () => {
    if (editingRef.current !== "exhibition") return;
    editingRef.current = null;
    setEditingField(null);
    const v = localExhibition.trim();
    if (v === (exhibition ?? "")) return;
    patch({ exhibition: v || null });
  };

  const saveDate = () => {
    if (editingRef.current !== "date") return;
    editingRef.current = null;
    setEditingField(null);
    if (!localDate || localDate === visitDate.slice(0, 10)) return;
    patch({ visitDate: localDate });
  };

  const dateLabel = new Date(visitDate).toLocaleDateString("fr-FR", {
    day: "numeric", month: "long", year: "numeric",
  });

  const inputCls = cn(
    "bg-transparent border-b focus:outline-none transition-colors",
    onCover
      ? "border-white/40 focus:border-white text-white placeholder:text-white/60"
      : "border-[var(--border-default)] focus:border-[var(--text-primary)]",
  );

  // Sur la cover : texte blanc + ombre portée, titre en grand (reprend l'ancien
  // titre statique de la couverture) ; sinon, styles sombres classiques.
  const titleCls = onCover
    ? "text-white font-light text-3xl md:text-5xl leading-[1.05] tracking-tight drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]"
    : "text-xl md:text-2xl font-light text-[var(--text-primary)]";
  const placeholderCls = onCover ? "text-white/70" : "text-[var(--text-secondary)]";
  const countCls = onCover ? "text-white/70" : "text-[var(--text-secondary)]";
  const subLineCls = onCover
    ? "text-white/85 drop-shadow-[0_1px_8px_rgba(0,0,0,0.6)]"
    : "text-[var(--text-secondary)]";
  // Anneau de focus clavier lisible sur la photo comme sur fond uni.
  const focusCls = cn(
    "rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2",
    onCover ? "focus-visible:ring-white/80 focus-visible:ring-offset-transparent" : "focus-visible:ring-[var(--text-primary)] focus-visible:ring-offset-[var(--bg-base)]",
  );
  // Zone de touche de 44 px sans grossir le texte : le titre gagne vers le haut,
  // lieu et date vers le bas, pour ne pas se recouvrir.
  const toucheCls = "relative after:absolute after:-inset-x-1 after:top-0 after:-bottom-6 after:content-['']";
  const dotCls = onCover ? "text-white/60" : "text-[var(--text-secondary)]";

  return (
    <div className="min-w-0">
      {/* Hiérarchie inversée : l'exposition est l'info principale (le lieu
          n'est qu'un contenant), le lieu passe en ligne secondaire. */}
      {editingField === "exhibition" ? (
        <input
          autoFocus
          value={localExhibition}
          onChange={(e) => setLocalExhibition(e.target.value)}
          onBlur={saveExhibition}
          onKeyDown={(e) => {
            if (e.key === "Enter") saveExhibition();
            if (e.key === "Escape") { editingRef.current = null; setLocalExhibition(exhibition ?? ""); setEditingField(null); }
          }}
          placeholder="Titre de l'exposition"
          aria-label="Titre de l'exposition"
          className={cn(inputCls, titleCls, "w-full max-w-md")}
        />
      ) : (
        // Bouton DANS le h1 (audit 2026-12-08) : un h1 cliquable n'était ni
        // focalisable ni activable au clavier. Le bouton hérite de la typo
        // (preflight Tailwind : font/color: inherit).
        <h1 className={titleCls}>
          <button
            type="button"
            onClick={() => setEditingField("exhibition")}
            className={cn(focusCls, "relative after:absolute after:inset-x-0 after:-top-3 after:bottom-0 after:content-[''] flex items-baseline gap-2 flex-wrap cursor-text group/title text-left")}
            title="Modifier le titre de l'exposition"
          >
            {exhibition || <span className={placeholderCls}>+ Titre de l&apos;exposition</span>}
            {nbImages > 0 && (
              <span className={cn("text-sm font-normal", countCls)}>{nbImages}<span className="sr-only"> image{nbImages > 1 ? "s" : ""}</span></span>
            )}
            <Pencil size={12} strokeWidth={2} aria-hidden className={cn("self-center opacity-0 group-hover/title:opacity-100 group-focus-visible/title:opacity-100 pointer-coarse:opacity-100 transition-opacity", countCls)} />
          </button>
        </h1>
      )}

      {/* <div> et non <p> : PlaceAutocomplete rend un conteneur bloc pour sa
          liste de suggestions, invalide à l'intérieur d'un paragraphe. */}
      <div className={cn("text-sm mt-0.5 flex items-center gap-1.5 flex-wrap", subLineCls)}>
        {editingField === "place" ? (
          <span className="inline-flex items-center gap-1.5">
            {/* Entrée = valider, Échap = annuler, perte de focus = valider
                (comme le titre) — le lieu n'avait ni blur ni Échap : on
                restait coincé en édition (audit 2026-12-08). La liste de
                suggestions consomme d'abord Entrée/Échap quand elle est ouverte. */}
            <PlaceAutocomplete
              value={localPlace}
              onChange={setLocalPlace}
              onSelectGeo={(geo) => { if (geo) savePlace(geo); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); savePlace(null); }
                if (e.key === "Escape") { e.preventDefault(); cancelPlace(); }
              }}
              // Léger différé : laisse aboutir un clic sur le bouton ✓ ou une
              // suggestion avant de valider le texte libre.
              onBlur={() => window.setTimeout(() => savePlace(null), 150)}
              autoFocus
              ariaLabel="Lieu de la visite"
              placeholder="Musée, ville…"
              className={cn(inputCls, "text-sm w-56")}
            />
            {/* Valide un lieu tapé librement (sans suggestion). `onMouseDown`
                neutralisé pour ne pas fermer la liste avant le clic. Cible
                ≥ 44px au tactile (24px auparavant). */}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => savePlace(null)}
              className="w-6 h-6 pointer-coarse:w-11 pointer-coarse:h-11 flex items-center justify-center rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
              title="Valider le lieu"
              aria-label="Valider le lieu"
            >
              <Check size={14} strokeWidth={2} />
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setEditingField("place")}
            className={cn(focusCls, toucheCls, "cursor-text text-left")}
            title="Modifier le lieu"
            aria-label={`Lieu : ${place} — modifier`}
          >
            {place}
          </button>
        )}
        <span className={dotCls}>·</span>
        {editingField === "date" ? (
          <input
            autoFocus
            type="date"
            value={localDate}
            onChange={(e) => setLocalDate(e.target.value)}
            onBlur={saveDate}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveDate();
              // Échap annule (auparavant impossible de renoncer au changement).
              if (e.key === "Escape") { editingRef.current = null; setLocalDate(visitDate.slice(0, 10)); setEditingField(null); }
            }}
            aria-label="Date de la visite"
            className={cn(inputCls, "text-sm")}
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditingField("date")}
            className={cn(focusCls, toucheCls, "cursor-text text-left")}
            title="Changer la date"
            aria-label={`Date : ${dateLabel} — modifier`}
          >
            {dateLabel}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className={cn("text-xs mt-1", onCover ? "text-red-300 drop-shadow-[0_1px_6px_rgba(0,0,0,0.7)]" : "text-red-400")}>
          {error}
        </p>
      )}
    </div>
  );
}
