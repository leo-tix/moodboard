"use client";

import { useState, useRef, useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X, MapPin, LocateFixed } from "lucide-react";
import { PlaceAutocomplete, type PlaceGeo } from "@/components/visits/PlaceAutocomplete";
import { useBackToClose } from "@/hooks/useBackToClose";

interface CreateVisitModalProps {
  /** IDs des inspirations à rattacher à la nouvelle visite */
  inspirationIds: string[];
  onClose: () => void;
  onCreated?: (visitId: string, place: string) => void;
}

const fld =
  "w-full bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-sm rounded px-3 py-2 focus:outline-none focus:border-[var(--border-default)] transition-colors placeholder:text-[var(--text-tertiary)]";

// Date du jour au format AAAA-MM-JJ dans le fuseau LOCAL. toISOString() donne
// la date UTC : entre minuit et 2 h en France, la visite était datée de la
// VEILLE (audit 2026-12-08).
function todayLocal(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Attend que l'entrée d'historique posée par useBackToClose soit retirée
// (son history.back() est asynchrone) avant d'exécuter `cb`. Sans ça, un
// router.push lancé dans onCreated pouvait être ANNULÉ par ce back() tardif
// (on revenait sur /visites au lieu d'ouvrir la nouvelle visite).
function afterModalHistoryPop(cb: () => void) {
  const state = typeof window !== "undefined" ? (window.history.state as { __modalBack?: boolean } | null) : null;
  if (!state?.__modalBack) { cb(); return; }
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    window.removeEventListener("popstate", run);
    cb();
  };
  window.addEventListener("popstate", run);
  window.setTimeout(run, 400); // filet si le popstate n'arrive jamais
}

// Création rapide d'une visite pour un lot d'inspirations (drag & drop bibliothèque,
// import batch...) — formulaire minimal, à la manière de AddToCollectionModal.
export function CreateVisitModal({ inspirationIds, onClose, onCreated }: CreateVisitModalProps) {
  const [place, setPlace] = useState("");
  const [exhibition, setExhibition] = useState("");
  const [visitDate, setVisitDate] = useState(todayLocal);
  const [geo, setGeo] = useState<PlaceGeo | null>(null);
  const [creating, setCreating] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const titleId = useId();
  // Garde-fou : fermeture pendant la création = on laisse la requête finir.
  const creatingRef = useRef(false);
  const close = () => { if (!creatingRef.current) onClose(); };

  // Retour système (Android, geste iOS) = fermer la modale, pas quitter la page.
  useBackToClose(true, close);

  // Échap ferme la modale — sauf si un champ l'a déjà consommée (liste de
  // suggestions du lieu ouverte → preventDefault, voir PlaceAutocomplete).
  // L'autofocus du lieu passe désormais par la prop autoFocus : l'ancien
  // inputRef n'était attaché à AUCUN champ (focus jamais posé).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Enrichissement auto (plan "friction zéro") : position GPS → reverse
  // geocoding Photon (le géocodeur déjà utilisé par PlaceAutocomplete) →
  // remplit lieu + coordonnées sans rien taper. Permission demandée
  // seulement au clic (onboarding contextuel), jamais à l'ouverture.
  const useMyLocation = () => {
    if (!navigator.geolocation) {
      setError("Géolocalisation non disponible sur cet appareil.");
      return;
    }
    setLocating(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        try {
          const res = await fetch(
            `https://photon.komoot.io/reverse?lat=${latitude}&lon=${longitude}&lang=fr`
          );
          const data = await res.json();
          const p = data?.features?.[0]?.properties ?? {};
          const name = p.name || [p.street, p.housenumber].filter(Boolean).join(" ") || "";
          const address = [name, p.city, p.country].filter(Boolean).join(", ");
          if (name) setPlace(name);
          setGeo({ latitude, longitude, address: address || `${latitude.toFixed(5)}, ${longitude.toFixed(5)}` });
        } catch {
          // Reverse geocoding indisponible : on garde quand même les coordonnées
          setGeo({ latitude, longitude, address: `${latitude.toFixed(5)}, ${longitude.toFixed(5)}` });
        } finally {
          setLocating(false);
        }
      },
      () => {
        setError("Position refusée ou indisponible.");
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const create = async () => {
    if (!place.trim() || creating) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setError("Hors ligne — connexion requise pour créer une visite.");
      return;
    }
    setCreating(true);
    creatingRef.current = true;
    setError("");
    try {
      const res = await fetch("/api/visits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          place: place.trim(),
          exhibition: exhibition.trim() || undefined,
          visitDate,
          inspirationIds,
          ...(geo ? { latitude: geo.latitude, longitude: geo.longitude, address: geo.address } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      // `error` peut être un objet zod (flatten) : on n'affiche qu'un texte.
      if (!res.ok || !data.id) throw new Error(typeof data.error === "string" ? data.error : "Création impossible.");
      creatingRef.current = false;
      onClose();
      afterModalHistoryPop(() => onCreated?.(data.id, data.place));
    } catch (e) {
      creatingRef.current = false;
      setError(e instanceof Error && e.message ? e.message : "Création impossible.");
    } finally {
      setCreating(false);
    }
  };

  const content = (
    <>
      <div className="fixed inset-0 bg-black/60 z-[60]" onClick={close} />

      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        initial={{ opacity: 0, scale: 0.96, y: 24 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 24 }}
        transition={{ duration: 0.16 }}
        className="fixed z-[61] bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-2xl flex flex-col inset-x-0 bottom-0 w-full rounded-t-2xl md:inset-x-auto md:bottom-auto md:top-1/2 md:left-1/2 md:-translate-x-1/2 md:-translate-y-1/2 md:w-80 md:rounded-lg"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="flex md:hidden justify-center pt-2.5 pb-0.5 flex-shrink-0">
          <div className="w-8 h-1 rounded-full bg-[var(--border-default)]" />
        </div>

        <div className="flex items-center justify-between px-4 py-2 md:py-3 border-b border-[var(--border-subtle)] flex-shrink-0">
          <p id={titleId} className="text-sm md:text-xs font-medium text-[var(--text-primary)]">
            Nouvelle visite
            {inspirationIds.length > 1 && (
              <span className="ml-1.5 text-[var(--text-tertiary)] font-normal">
                ({inspirationIds.length} images)
              </span>
            )}
          </p>
          <button
            type="button"
            onClick={close}
            aria-label="Fermer"
            className="w-9 h-9 md:w-auto md:h-auto flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] transition-colors leading-none"
          >
            <X size={16} strokeWidth={2} />
          </button>
        </div>

        {/* <form> : Entrée dans n'importe quel champ crée la visite (sauf
            quand la liste de suggestions consomme Entrée pour choisir un lieu). */}
        <form
          className="p-4 space-y-3"
          onSubmit={(e) => { e.preventDefault(); create(); }}
        >
          <div className="flex gap-2">
            <div className="flex-1 min-w-0">
              <PlaceAutocomplete
                className={fld}
                placeholder="Lieu * (musée, galerie…)"
                ariaLabel="Lieu de la visite"
                autoFocus
                value={place}
                onChange={setPlace}
                onSelectGeo={setGeo}
              />
            </div>
            <button
              type="button"
              onClick={useMyLocation}
              disabled={locating}
              title="Utiliser ma position actuelle"
              aria-label="Utiliser ma position actuelle"
              className="flex-shrink-0 w-10 rounded border border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-default)] transition-colors flex items-center justify-center disabled:opacity-50"
            >
              {locating ? (
                <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
              ) : (
                <LocateFixed size={15} strokeWidth={1.8} />
              )}
            </button>
          </div>
          {geo && (
            <p className="text-[10px] text-[var(--text-tertiary)] -mt-1.5 truncate inline-flex items-center gap-1"><MapPin size={11} strokeWidth={1.75} /> {geo.address}</p>
          )}
          <input
            className={fld}
            placeholder="Exposition (optionnel)"
            aria-label="Exposition (optionnel)"
            value={exhibition}
            onChange={(e) => setExhibition(e.target.value)}
          />
          <input
            type="date"
            aria-label="Date de la visite"
            className={fld}
            value={visitDate}
            onChange={(e) => setVisitDate(e.target.value)}
          />
          {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
          <button
            type="submit"
            disabled={creating || !place.trim()}
            className="w-full py-2 text-sm font-medium bg-[var(--text-primary)] text-[var(--bg-base)] rounded-md disabled:opacity-40 hover:opacity-90 transition-opacity"
          >
            {creating ? "Création…" : inspirationIds.length > 0 ? "Créer et rattacher" : "Créer la visite"}
          </button>
        </form>
      </motion.div>
    </>
  );

  if (typeof window === "undefined") return null;
  return createPortal(<AnimatePresence>{content}</AnimatePresence>, document.body);
}
