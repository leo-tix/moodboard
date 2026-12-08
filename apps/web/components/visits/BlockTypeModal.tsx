"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Type, Mic, MapPin, Link2, Video, Star, ListChecks, Milestone, Landmark, Ticket, Palette, BookOpen, PenLine, SeparatorHorizontal, Loader2, X, CloudOff, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useServerReachable } from "@/lib/offline/useServerReachable";
import { parseYouTubeId } from "@/lib/visits/linkPreview";
import { PlaceAutocomplete, type PlaceGeo } from "@/components/visits/PlaceAutocomplete";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useKeyboardSafeViewport } from "@/components/visits/useKeyboardSafeViewport";

// Message lisible d'une création refusée (la promesse rejette avec un Error
// dont le message est destiné à l'utilisateur — cf. VisitJournal).
const errorMessage = (e: unknown) =>
  e instanceof Error && e.message ? e.message : "L'ajout a échoué. Vérifiez votre connexion, puis réessayez.";

// Message d'erreur inline des sous-écrans (lien, carte, fiche wiki).
function InlineError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-[11px] leading-snug text-red-400">
      {message}
    </p>
  );
}

// Pop-up UNIQUE de choix de type de tuile — grille bento (2026-07-15).
// Centrée + voile flouté, IDENTIQUE mobile et desktop (demande explicite
// utilisateur 2026-07-14 : "simplifier au max l'ergonomie" — plus de logique
// d'ancrage/débordement d'écran à gérer par point d'entrée). Un seul
// composant sert tous les points d'entrée du bouton "+ Ajouter" de la grille.
interface BlockTypeModalProps {
  onClose: () => void;
  /** Un seul module texte (titre/paragraphe/citation = formatage interne). */
  onSelectText: () => void;
  onSelectAudio: () => void;
  // Lien / YouTube / carte / fiche wiki : la promesse se RÉSOUT une fois la
  // tuile créée (le parent ferme alors la pop-up) et REJETTE en cas d'échec —
  // la pop-up reste ouverte avec la saisie intacte et un message inline.
  // Auparavant elle se fermait avant la requête : en cas d'échec l'URL tapée
  // était perdue, sans aucun message (audit 2026-12-08).
  onSelectEmbed: (kind: "LINK" | "YOUTUBE", url: string) => void | Promise<void>;
  onSelectMap: (locationName: string, latitude: number, longitude: number) => void | Promise<void>;
  onSelectHighlight: () => void;
  onSelectChecklist: () => void;
  onSelectTimeline: () => void;
  onSelectCartel: () => void;
  onSelectTicket: () => void;
  onSelectPalette: () => void;
  /** Fiche wiki : `title` (page exacte choisie) OU `name` (recherche libre). */
  onSelectArtist: (payload: { title?: string; name?: string }) => void | Promise<void>;
  onSelectSketch: () => void;
  onSelectSeparator: () => void;
}

// Modules qui ne peuvent PAS fonctionner sans réseau (cf. docs/carnet-hors-ligne.md §11) :
//  · Carte      — recherche de lieu (Photon) ET tuiles de fond, toutes deux distantes
//  · Lien/YouTube — métadonnées de l'aperçu récupérées à distance
//  · Fiche wiki — Wikipédia/Wikidata
// Les autres se saisissent très bien hors ligne. Le cartel en fait partie :
// seule sa fonction de SCAN est distante (tesseract.js et ses données de
// langue sont téléchargés à la volée), pas la saisie manuelle.
export function BlockTypeModal({ onClose, onSelectText, onSelectAudio, onSelectEmbed, onSelectMap, onSelectHighlight, onSelectChecklist, onSelectTimeline, onSelectCartel, onSelectTicket, onSelectPalette, onSelectArtist, onSelectSketch, onSelectSeparator }: BlockTypeModalProps) {
  // Sonde réelle : `navigator.onLine` mentirait sur un wifi captif.
  const joignable = useServerReachable();
  const horsLigne = joignable === false;
  const [mode, setMode] = useState<"menu" | "LINK" | "YOUTUBE" | "MAP" | "ARTIST">("menu");
  // Bouton retour du téléphone = fermer la pop-up (et non quitter la page).
  useBackToClose(true, onClose);
  // Tactile : pop-up ancrée au-dessus du clavier virtuel (champ URL, lieu…).
  const vp = useKeyboardSafeViewport();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // À l'intérieur d'un sous-écran (lien/image), Escape revient au menu —
      // sinon ferme carrément la pop-up.
      if (mode !== "menu") setMode("menu");
      else onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mode, onClose]);

  const title =
    mode === "menu" ? "Ajouter une tuile" : mode === "MAP" ? "Ajouter une carte" : mode === "ARTIST" ? "Fiche wiki" : mode === "YOUTUBE" ? "Lien YouTube" : "Lien externe";

  const content = (
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.15 }}
        className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[70]"
        onClick={onClose}
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
        transition={{ duration: 0.16 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="block-type-title"
        className={cn(
          "fixed z-[71] left-1/2 -translate-x-1/2 w-[calc(100vw-2rem)] max-w-xs bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-xl shadow-2xl overflow-hidden",
          !vp && "top-1/2 -translate-y-1/2"
        )}
        style={vp ? { top: vp.top + 12, maxHeight: Math.min(448, vp.height - 24) } : { maxHeight: "min(28rem, 80dvh)" }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-subtle)] flex-shrink-0">
          <p id="block-type-title" className="text-sm font-medium text-[var(--text-primary)]">{title}</p>
          <button
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors"
            aria-label="Fermer"
          >
            <X size={16} strokeWidth={2} />
          </button>
        </div>

        {mode === "menu" && (
          <div className="p-2 overflow-y-auto" style={{ maxHeight: vp ? Math.min(384, vp.height - 88) : "min(24rem, 68dvh)" }}>
            {/* Sections thématiques : le catalogue s'étoffe (modules « musée »),
                on regroupe pour garder le choix lisible. */}
            {horsLigne && (
              <p className="mx-2 mb-2 flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                <CloudOff size={13} strokeWidth={2} className="mt-px shrink-0" />
                <span>
                  Serveur injoignable. Les modules grisés ont besoin d&apos;internet
                  (carte, lien, YouTube, fiche wiki) — tous les autres fonctionnent.
                </span>
              </p>
            )}
            <BlockSection label="Contenu">
              {/* Un seul module texte : titre, paragraphe et citation sont des
                  options de formatage à l'intérieur (fusion 2026-07-18). */}
              <BlockOption icon={Type} label="Texte" onClick={onSelectText} />
              <BlockOption icon={Mic} label="Audio" onClick={onSelectAudio} />
              <BlockOption icon={MapPin} label="Carte" onClick={() => setMode("MAP")} offline={horsLigne} />
              <BlockOption icon={Link2} label="Lien externe" onClick={() => setMode("LINK")} offline={horsLigne} />
              <BlockOption icon={Video} label="YouTube" onClick={() => setMode("YOUTUBE")} offline={horsLigne} />
            </BlockSection>
            <BlockSection label="Musée">
              <BlockOption icon={Landmark} label="Cartel" onClick={onSelectCartel} />
              <BlockOption icon={Ticket} label="Billet" onClick={onSelectTicket} />
              <BlockOption icon={Palette} label="Palette" onClick={onSelectPalette} />
              <BlockOption icon={BookOpen} label="Fiche wiki" onClick={() => setMode("ARTIST")} offline={horsLigne} />
              <BlockOption icon={PenLine} label="Croquis" onClick={onSelectSketch} />
              <BlockOption icon={Star} label="Coup de cœur" onClick={onSelectHighlight} />
            </BlockSection>
            <BlockSection label="Structure">
              <BlockOption icon={ListChecks} label="Checklist" onClick={onSelectChecklist} />
              <BlockOption icon={Milestone} label="Frise" onClick={onSelectTimeline} />
              <BlockOption icon={SeparatorHorizontal} label="Séparateur" onClick={onSelectSeparator} />
            </BlockSection>
          </div>
        )}

        {(mode === "LINK" || mode === "YOUTUBE") && (
          <EmbedUrlForm kind={mode} onCancel={() => setMode("menu")} onSubmit={(url) => onSelectEmbed(mode, url)} />
        )}

        {mode === "MAP" && <MapForm onCancel={() => setMode("menu")} onSubmit={onSelectMap} />}

        {mode === "ARTIST" && <WikiSearchForm onCancel={() => setMode("menu")} onSubmit={onSelectArtist} />}
      </motion.div>
    </>
  );

  return createPortal(<AnimatePresence>{content}</AnimatePresence>, document.body);
}

// Recherche de lieu (Photon, voir PlaceAutocomplete.tsx) pour créer une tuile
// carte — distincte de la géoloc globale de la visite (Visit.latitude/
// longitude, carte de couverture).
function MapForm({
  onCancel,
  onSubmit,
}: {
  onCancel: () => void;
  onSubmit: (locationName: string, latitude: number, longitude: number) => void | Promise<void>;
}) {
  const [value, setValue] = useState("");
  const [geo, setGeo] = useState<PlaceGeo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!geo || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value.trim() || geo.address, geo.latitude, geo.longitude);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <div className="p-4 space-y-3">
      <PlaceAutocomplete
        value={value}
        onChange={(v) => { setValue(v); setGeo(null); }}
        onSelectGeo={setGeo}
        placeholder="Rechercher un lieu…"
        className="w-full bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--text-tertiary)] placeholder:text-[var(--text-tertiary)]"
      />
      <InlineError message={error} />
      <div className="flex items-center justify-end gap-2">
        <button onClick={onCancel} className="px-3 py-1.5 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors">
          ← Retour
        </button>
        <button
          onClick={submit}
          disabled={!geo || busy}
          className="px-3.5 py-1.5 text-xs rounded-lg bg-[var(--text-primary)] text-[var(--bg-base)] disabled:opacity-40 transition-opacity"
        >
          {busy ? "Envoi…" : "Ajouter"}
        </button>
      </div>
    </div>
  );
}

// Recherche d'un artiste par nom → fiche Wikipédia (résolue côté serveur).
// Recherche Wikipédia FR avec AUTO-SUGGESTIONS (2026-07-19) : l'utilisateur
// tape, choisit la bonne page dans la liste (évite les homonymes / mauvaise
// résolution). Suggestions via l'API opensearch (CORS origin=*), côté client.
interface WikiSuggestion { title: string; desc: string }
function WikiSearchForm({ onCancel, onSubmit }: { onCancel: () => void; onSubmit: (p: { title?: string; name?: string }) => void | Promise<void> }) {
  const [q, setQ] = useState("");
  const [suggestions, setSuggestions] = useState<WikiSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const reqId = useRef(0);
  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) { setSuggestions([]); setLoading(false); return; }
    setLoading(true);
    const id = ++reqId.current;
    const t = setTimeout(async () => {
      try {
        // opensearch → [q, titres[], descriptions[], urls[]]
        const res = await fetch(
          `https://fr.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=6&namespace=0&format=json&origin=*`,
        );
        const data = (await res.json()) as [string, string[], string[], string[]];
        if (id !== reqId.current) return; // réponse obsolète
        const titles = data[1] ?? [];
        const descs = data[2] ?? [];
        setSuggestions(titles.map((title, i) => ({ title, desc: descs[i] ?? "" })));
      } catch {
        if (id === reqId.current) setSuggestions([]);
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const send = async (payload: { title?: string; name?: string }) => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(payload);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  const pick = (title: string) => { if (busy) return; void send({ title }); };
  const submitFree = () => { const n = q.trim(); if (!n || busy) return; void send({ name: n }); };

  return (
    <div className="p-4 space-y-2">
      <div className="relative">
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { if (suggestions[0]) pick(suggestions[0].title); else submitFree(); } }}
          placeholder="Rechercher sur Wikipédia (artiste, mouvement, lieu…)"
          className="w-full bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--text-tertiary)] placeholder:text-[var(--text-tertiary)]"
        />
        {loading && <Loader2 size={14} className="animate-spin absolute right-3 top-2.5 text-[var(--text-tertiary)]" />}
      </div>

      {suggestions.length > 0 && (
        <ul className="max-h-56 overflow-y-auto rounded-lg border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
          {suggestions.map((s) => (
            <li key={s.title}>
              <button
                type="button"
                onClick={() => pick(s.title)}
                disabled={busy}
                className="w-full text-left px-3 py-2 hover:bg-[var(--bg-surface)] transition-colors disabled:opacity-50"
              >
                <p className="text-sm text-[var(--text-primary)] truncate">{s.title}</p>
                {s.desc && <p className="text-[11px] text-[var(--text-tertiary)] truncate">{s.desc}</p>}
              </button>
            </li>
          ))}
        </ul>
      )}

      <InlineError message={error} />
      <p className="text-[10px] text-[var(--text-tertiary)]">Choisis la bonne page — nom, dates, notice et portrait sont repris de Wikipédia.</p>
      <div className="flex items-center justify-between gap-2">
        <button onClick={onCancel} className="px-3 py-1.5 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors">← Retour</button>
        {busy && <span className="text-xs text-[var(--text-tertiary)] flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Envoi…</span>}
      </div>
    </div>
  );
}

function BlockSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-1 last:mb-0">
      <p className="px-2 pt-2 pb-1 text-[10px] uppercase tracking-widest text-[var(--text-tertiary)]">{label}</p>
      <div className="grid grid-cols-3 gap-1">{children}</div>
    </div>
  );
}

function BlockOption({ icon: Icon, label, onClick, offline }: {
  icon: LucideIcon; label: string; onClick: () => void;
  /** true = ce module a besoin du réseau et le serveur est injoignable. */
  offline?: boolean;
}) {
  return (
    <button
      onClick={offline ? undefined : onClick}
      disabled={offline}
      title={offline ? "Indisponible hors ligne — ce module a besoin d'internet." : undefined}
      className={cn(
        "relative flex flex-col items-center gap-1.5 py-3 rounded-lg text-[11px] transition-colors",
        offline
          ? "text-[var(--text-tertiary)] opacity-45 cursor-not-allowed"
          : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]",
      )}
    >
      <span className="relative">
        <Icon size={18} strokeWidth={1.75} />
        {offline && (
          <CloudOff size={11} strokeWidth={2.2} className="absolute -bottom-1 -right-2 text-[var(--text-tertiary)]" />
        )}
      </span>
      {label}
    </button>
  );
}

// Saisie d'URL pour créer un bloc lien/embed — même logique que l'ancien
// EmbedUrlInput (VisitJournal.tsx), juste restylé pour vivre dans le corps de
// la pop-up centrale au lieu d'un panneau flottant autonome.
function EmbedUrlForm({
  kind,
  onCancel,
  onSubmit,
}: {
  kind: "LINK" | "YOUTUBE";
  onCancel: () => void;
  onSubmit: (url: string) => void | Promise<void>;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const valid = (() => {
    try {
      new URL(url.trim());
    } catch {
      return false;
    }
    return kind === "YOUTUBE" ? parseYouTubeId(url.trim()) !== null : /^https?:\/\//i.test(url.trim());
  })();

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(url.trim());
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <div className="p-4 space-y-3">
      <input
        ref={inputRef}
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
        }}
        placeholder={kind === "YOUTUBE" ? "https://youtube.com/watch?v=…" : "https://…"}
        className="w-full bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-lg px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--text-tertiary)] placeholder:text-[var(--text-tertiary)]"
      />
      <InlineError message={error} />
      <div className="flex items-center justify-end gap-2">
        <button onClick={onCancel} className="px-3 py-1.5 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors">
          ← Retour
        </button>
        <button
          onClick={submit}
          disabled={!valid || busy}
          className="px-3.5 py-1.5 text-xs rounded-lg bg-[var(--text-primary)] text-[var(--bg-base)] disabled:opacity-40 transition-opacity"
        >
          {busy ? "Envoi…" : "Ajouter"}
        </button>
      </div>
    </div>
  );
}
