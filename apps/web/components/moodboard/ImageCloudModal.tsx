"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Loader2, CheckSquare, RotateCw } from "lucide-react";
import { ImageCloudScene } from "@/components/moodboard/ImageCloudScene";
import { getThumbnailUrl } from "@/lib/storage/urls";
import { MODES, type CloudMode } from "@/lib/moodboard/cloudLayout";
import { versCharge, estRebond, type LibraryAddPayload } from "@/lib/moodboard/libraryInsert";
import type { CloudImage } from "@/app/api/library/cloud/route";

interface Props {
  open: boolean;
  /** Déclenche le chargement AVANT l'ouverture (survol du bouton). */
  precharger?: boolean;
  onClose: () => void;
  /** Identifiants déjà présents sur la planche — assombris dans le nuage. */
  dejaPosees: Set<string>;
  /** Une image (clic) ou un lot (« Ajouter (N) ») : un seul appel = un seul ajout sur la planche. */
  onAdd: (items: LibraryAddPayload[]) => void;
}

interface CarteEnVol {
  id: number;
  url: string;
  x: number;
  y: number;
}

export function ImageCloudModal({ open, precharger, onClose, dejaPosees, onAdd }: Props) {
  const [images, setImages] = useState<CloudImage[] | null>(null);
  const [tronque, setTronque] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [mode, setMode] = useState<CloudMode>("tags");
  const [progres, setProgres] = useState({ c: 0, t: 0 });
  const [vols, setVols] = useState<CarteEnVol[]>([]);
  const [ajoutees, setAjoutees] = useState(0);
  const [taille, setTaille] = useState(7);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [modeSelection, setModeSelection] = useState(false);
  const [aConfirmer, setAConfirmer] = useState<{ img: CloudImage; x: number; y: number } | null>(null);
  const [tactile, setTactile] = useState(false);
  const scene = useRef<HTMLDivElement>(null);
  const boutonLot = useRef<HTMLButtonElement>(null);
  const volId = useRef(0);
  const dernierPick = useRef<{ id: string; t: number } | null>(null);

  // Gestes affichés selon l'appareil : un écran tactile sans souris n'a ni
  // molette ni Maj.
  useEffect(() => {
    const mq = window.matchMedia("(hover: none) and (pointer: coarse)");
    const maj = () => setTactile(mq.matches);
    maj();
    mq.addEventListener("change", maj);
    return () => mq.removeEventListener("change", maj);
  }, []);

  // Chaque ouverture est une nouvelle session : compteur, sélection et
  // erreur repartent de zéro (une erreur réseau passée relance le chargement).
  // (Ajustement pendant le rendu plutôt qu'un effet : pas de rendu en cascade.)
  const [ouvertAvant, setOuvertAvant] = useState(open);
  if (open !== ouvertAvant) {
    setOuvertAvant(open);
    if (open) {
      setErreur(null);
      setAjoutees(0);
      setSelection(new Set());
      setAConfirmer(null);
    }
  }

  // Taille des vignettes : transmise par événement DOM, pas par prop. La
  // scène se remonterait autrement, et rechargerait tous les atlas pour un
  // simple changement d'échelle.
  useEffect(() => {
    scene.current?.querySelector<HTMLElement>("[data-cloud]")
      ?.dispatchEvent(new CustomEvent("cloud-taille", { detail: taille }));
  }, [taille]);

  // Chargé une SEULE fois, et si possible AVANT l'ouverture.
  //
  // Mesuré : entre le clic et la première image, 2,1 s partaient dans cet
  // appel (latence de la base) contre 100 ms pour monter toute la scène. Le
  // survol du bouton suffit à prendre cette avance, sans rien coûter à qui
  // n'ouvre jamais le nuage.
  // Après un échec, remettre `erreur` à null (Réessayer, réouverture) relance.
  useEffect(() => {
    if ((!open && !precharger) || images || erreur) return;
    let vivant = true;
    fetch("/api/library/cloud")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (!vivant) return;
        setImages(d.images ?? []);
        setTronque(!!d.tronque);
      })
      .catch(() => { if (vivant) setErreur("Impossible de charger la bibliothèque."); });
    return () => { vivant = false; };
  }, [open, precharger, images, erreur]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Échap ferme d'abord la petite confirmation, puis le nuage.
      if (aConfirmer) setAConfirmer(null);
      else onClose();
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [open, onClose, aConfirmer]);

  const lancerVol = useCallback((url: string, x: number, y: number) => {
    // La carte part du point cliqué et file vers le coin bas-droit, où se
    // trouve le compteur : le geste reste lisible sans fermer le nuage, ce
    // qui permet d'enchaîner les ajouts.
    const id = ++volId.current;
    setVols((v) => [...v, { id, url, x, y }]);
    window.setTimeout(() => setVols((v) => v.filter((c) => c.id !== id)), 900);
  }, []);

  const inserer = useCallback(
    (img: CloudImage, x: number, y: number) => {
      onAdd([versCharge(img)]);
      setAjoutees((n) => n + 1);
      lancerVol(getThumbnailUrl(img.k), x, y);
    },
    [onAdd, lancerVol],
  );

  const basculer = useCallback((id: string) => {
    setSelection((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  }, []);

  const surPick = useCallback(
    (img: CloudImage, x: number, y: number, opts?: { multi: boolean }) => {
      const t = performance.now();
      if (estRebond(dernierPick.current, img.id, t)) return;
      dernierPick.current = { id: img.id, t };
      setAConfirmer(null);
      if (modeSelection || opts?.multi) { basculer(img.id); return; }
      // Déjà posée : on demande, plutôt que de créer un doublon par mégarde.
      if (dejaPosees.has(img.id)) { setAConfirmer({ img, x, y }); return; }
      inserer(img, x, y);
    },
    [modeSelection, basculer, dejaPosees, inserer],
  );

  const ajouterLot = useCallback(() => {
    if (!images || selection.size === 0) return;
    const lot = images.filter((i) => selection.has(i.id));
    if (lot.length === 0) return;
    // Un seul appel : une seule mise à jour de la planche, en grille, et un
    // seul cran d'annulation.
    onAdd(lot.map(versCharge));
    setAjoutees((n) => n + lot.length);
    setSelection(new Set());
    const r = boutonLot.current?.getBoundingClientRect();
    if (r) lancerVol(getThumbnailUrl(lot[0].k), r.left + r.width / 2, r.top + r.height / 2);
  }, [images, selection, onAdd, lancerVol]);

  if (!open || typeof document === "undefined") return null;

  const chargement = !erreur && (!images || (progres.t > 0 && progres.c < progres.t));
  const dejaDansLot = images && selection.size > 0
    ? [...selection].filter((id) => dejaPosees.has(id)).length
    : 0;
  const aide = tactile
    ? ["Un doigt pour tourner", "Deux doigts pour déplacer", "Pincer pour zoomer", "Appui long pour s'approcher",
       modeSelection ? "Toucher pour cocher" : "Toucher pour ajouter"]
    : ["Glisser pour tourner", "Clic droit ou Maj + glisser pour déplacer", "Molette pour zoomer",
       "Appui long ou F pour s'approcher · R pour recentrer",
       modeSelection ? "Cliquer pour cocher" : "Cliquer pour ajouter · Maj + clic pour cocher"];

  return createPortal(
    <div className="fixed inset-0 z-[200] bg-[var(--bg-base)]/97 backdrop-blur-sm flex flex-col">
      {/* Barre : modes de tri à gauche (défilables sur petit écran), puis
          taille et sélection ; compteur et fermeture à droite. */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border-subtle)] shrink-0 min-w-0">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => setMode(m.id)}
              className={`shrink-0 whitespace-nowrap px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                mode === m.id
                  ? "bg-[var(--text-primary)] text-[var(--bg-base)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <label className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--text-tertiary)]">
          <span className="hidden md:inline">Taille</span>
          <input
            type="range" min={3} max={16} step={0.5} value={taille}
            onChange={(e) => setTaille(Number(e.target.value))}
            aria-label="Taille des vignettes"
            className="w-16 md:w-24 accent-[var(--text-primary)]"
          />
        </label>

        <button
          onClick={() => setModeSelection((v) => !v)}
          aria-pressed={modeSelection}
          title={tactile ? "Toucher une image la coche au lieu de l'ajouter" : "Cliquer une image la coche au lieu de l'ajouter (ou Maj + clic)"}
          className={`shrink-0 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
            modeSelection
              ? "bg-[var(--text-primary)] text-[var(--bg-base)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
          }`}
        >
          <CheckSquare size={12} strokeWidth={2} />
          Sélection
        </button>

        <span className="ml-auto shrink-0 flex items-center gap-3 text-xs text-[var(--text-tertiary)]">
          {chargement && (
            <span className="flex items-center gap-1.5">
              <Loader2 size={12} className="animate-spin" strokeWidth={2} />
              {progres.t > 0 ? `${progres.c} / ${progres.t}` : "Chargement"}
            </span>
          )}
          {ajoutees > 0 && (
            <span className="text-[var(--text-primary)]">
              {ajoutees} ajoutée{ajoutees > 1 ? "s" : ""}
            </span>
          )}
          <button
            onClick={onClose}
            aria-label="Fermer"
            className="p-1.5 rounded-lg hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors"
          >
            <X size={16} strokeWidth={2} />
          </button>
        </span>
      </div>

      <div className="relative flex-1 min-h-0">
        {erreur ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
            <p className="text-sm text-red-400">{erreur}</p>
            <button
              onClick={() => setErreur(null)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-80 transition-opacity"
            >
              <RotateCw size={12} strokeWidth={2} />
              Réessayer
            </button>
          </div>
        ) : images && images.length === 0 ? (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-[var(--text-tertiary)]">
            Ta bibliothèque est vide.
          </p>
        ) : images ? (
          <div ref={scene} data-taille={taille} className="absolute inset-0">
          <ImageCloudScene
            images={images}
            mode={mode}
            dejaPosees={dejaPosees}
            selection={selection}
            onPick={surPick}
            onProgres={(c, t) => setProgres({ c, t })}
          />
          </div>
        ) : null}

        {tronque && images && !erreur && (
          <p className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-[var(--bg-elevated)] text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
            Les {images.length.toLocaleString("fr-FR")} images les plus récentes sont affichées : ta bibliothèque en compte davantage.
          </p>
        )}

        {/* Confirmation d'un doublon, au point cliqué. */}
        {aConfirmer && (
          <div
            role="dialog"
            aria-label="Image déjà sur la planche"
            className="fixed z-[205] flex items-center gap-2 px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-lg text-xs text-[var(--text-primary)]"
            style={{
              left: Math.max(8, Math.min(aConfirmer.x - 150, (typeof window !== "undefined" ? window.innerWidth : 1000) - 308)),
              top: Math.max(8, aConfirmer.y + 16),
            }}
          >
            <span className="whitespace-nowrap">Déjà sur la planche — ajouter quand même ?</span>
            <button
              autoFocus
              onClick={() => { const c = aConfirmer; setAConfirmer(null); inserer(c.img, c.x, c.y); }}
              className="px-2 py-1 rounded-lg bg-[var(--text-primary)] text-[var(--bg-base)]"
            >
              Ajouter
            </button>
            <button
              onClick={() => setAConfirmer(null)}
              className="px-2 py-1 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-base)]"
            >
              Annuler
            </button>
          </div>
        )}

        {/* Lot coché : un seul ajout, en grille. */}
        {selection.size > 0 && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2 px-2 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-lg text-xs">
            <button
              ref={boutonLot}
              onClick={ajouterLot}
              className="px-3 py-1.5 rounded-lg bg-[var(--text-primary)] text-[var(--bg-base)] whitespace-nowrap"
            >
              Ajouter ({selection.size})
            </button>
            {dejaDansLot > 0 && (
              <span className="text-[var(--text-tertiary)] whitespace-nowrap">
                dont {dejaDansLot} déjà sur la planche
              </span>
            )}
            <button
              onClick={() => setSelection(new Set())}
              className="px-2 py-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-base)] whitespace-nowrap"
            >
              Tout décocher
            </button>
          </div>
        )}

        <p className={`pointer-events-none absolute bottom-4 right-5 text-[10px] uppercase tracking-wide text-[var(--text-tertiary)] leading-relaxed text-right ${selection.size > 0 ? "hidden md:block" : ""}`}>
          {aide.map((l, i) => (
            <span key={i}>{i > 0 && <br />}{l}</span>
          ))}
        </p>
      </div>

      {/* Cartes en vol — hors du flux, superposées à tout. */}
      {vols.map((c) => (
        <span
          key={c.id}
          className="pointer-events-none fixed z-[210] w-28 h-36 carte-vol"
          style={{ left: c.x - 56, top: c.y - 72 }}
        >
          <span className="carte-face">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={c.url} alt="" className="w-full h-full object-cover rounded-xl" />
            <span className="carte-holo" />
            <span className="carte-eclat" />
          </span>
        </span>
      ))}

      <style jsx global>{`
        /* CARTE À COLLECTIONNER.
           Structure et techniques reprises de pokemon-cards-css (S. Goellner) :
           un dégradé arc-en-ciel en color-dodge, des barres en hard-light
           et un halo radial en luminosity. C'est la
           superposition de ces trois couches, et non un simple reflet, qui
           donne la matière holographique. */
        .carte-vol {
          display: block;
          transform-style: preserve-3d;
          animation: carteVol 1s cubic-bezier(0.32, 0, 0.2, 1) forwards;
        }
        .carte-face {
          position: relative; display: block; width: 100%; height: 100%;
          border-radius: 0.75rem; overflow: hidden;
          box-shadow: 0 18px 50px -12px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255, 255, 255, 0.14);
        }
        .carte-face > span { position: absolute; inset: 0; pointer-events: none; }

        .carte-holo {
          background-image:
            repeating-linear-gradient(110deg,
              #a259ff 0%, #4d8bff 6%, #43e0a0 12%, #ffe259 18%, #ff5f6d 24%,
              #a259ff 30%, #4d8bff 36%, #43e0a0 42%, #ffe259 48%, #ff5f6d 54%,
              #a259ff 60%, #4d8bff 66%, #43e0a0 72%, #ffe259 78%, #ff5f6d 84%),
            repeating-linear-gradient(90deg,
              hsla(0, 0%, 70%, 0.45) 0 3%, hsla(0, 0%, 0%, 0.45) 3% 6%);
          background-size: 400% 400%, auto;
          background-blend-mode: overlay;
          mix-blend-mode: color-dodge;
          filter: brightness(1.1) contrast(1.1) saturate(1.2);
          opacity: 0.85;
          animation: holoDefile 1s linear forwards;
        }
        .carte-eclat {
          background: radial-gradient(farthest-corner circle at 32% 26%,
            hsla(0, 0%, 96%, 0.85) 0%, hsla(0, 0%, 78%, 0.12) 26%, hsl(0, 0%, 0%) 88%);
          mix-blend-mode: luminosity;
          filter: brightness(0.62) contrast(3.4);
          animation: eclatBalaye 1s ease-out forwards;
        }
        @keyframes holoDefile {
          0% { background-position: 0% 50%, 0 0; }
          100% { background-position: 220% 50%, 0 0; }
        }
        @keyframes eclatBalaye {
          0% { background-position: 0% 0%; opacity: 0.15; }
          40% { opacity: 1; }
          100% { background-position: 100% 100%; opacity: 0; }
        }

        /* La carte se retourne en filant vers le compteur d'ajouts : elle donne
           le sentiment d'un objet qu'on retourne et qu'on pose, plutôt que
           d'une vignette qui glisse. */
        @keyframes carteVol {
          0%   { transform: perspective(900px) rotateY(0deg) rotateZ(0deg) scale(1); opacity: 1; }
          20%  { transform: perspective(900px) rotateY(90deg) rotateZ(-4deg) scale(1.14); opacity: 1; }
          60%  { transform: perspective(900px) rotateY(360deg) rotateZ(6deg) scale(0.8) translate(19vw, -23vh); opacity: 1; }
          100% { transform: perspective(900px) rotateY(560deg) rotateZ(10deg) scale(0.16) translate(35vw, -41vh); opacity: 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          /* Un objet qui tournoie à l'écran est un déclencheur classique de
             gêne vestibulaire : on garde l'information, pas le mouvement. */
          .carte-vol { animation: none; opacity: 0; transition: opacity 0.3s; }
          .carte-holo, .carte-eclat { animation: none; opacity: 0; }
        }
      `}</style>
    </div>,
    document.body,
  );
}
