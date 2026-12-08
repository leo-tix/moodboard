"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import { Check, CheckCheck, ImagePlus, ScanText } from "lucide-react";
import { cn } from "@/lib/utils";
import { SlashCommand } from "./tiptap/SlashCommand";
import { MobileFormatBar } from "./MobileFormatBar";
import { CartelScanModal } from "./bento/CartelScanModal";

// Texte OCR brut d'un panneau → HTML de paragraphes (échappé). Une ligne vide
// sépare les paragraphes ; à l'intérieur, les retours de ligne (césures) sont
// recollés en un flux.
function rawTextToHtml(raw: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return raw
    .trim()
    .split(/\n{2,}/)
    .map((para) => esc(para.replace(/\n/g, " ").trim()))
    .filter(Boolean)
    .map((p) => `<p>${p}</p>`)
    .join("");
}

// ── Bloc de texte pur du carnet façon Notion ────────────────────────────────
// `content` est stocké en HTML (sortie de `editor.getHTML()`) dans
// VisitNote.content. StarterKit couvre : sous-titre (H3), gras/italique,
// listes. Le Titre (H2) est un bloc autonome (VisitTitle, voir
// TitleEditor.tsx) depuis le 2026-07-13 — un bloc texte ne contient plus de
// titre/image/audio/citation intégrés. La toolbar fantôme (BubbleMenu au
// surlignage) et la commande "/" (SlashCommand) couvrent le formatage inline
// et les blocs de texte (sous-titre/paragraphe/listes) — plus de titre, de
// citation ni d'image/audio dans ce menu, devenus des types de blocs à part
// entière du carnet (voir VisitJournal).

const BASE_EXTENSIONS = [
  StarterKit.configure({
    // Module texte UNIQUE (2026-07-18) : le titre (H1), le sous-titre (H2),
    // l'intertitre (H3) et la citation sont désormais des options de formatage
    // de ce seul bloc — plus de blocs Titre/Citation séparés.
    heading: { levels: [1, 2, 3] },
    codeBlock: false,
    horizontalRule: false,
  }),
];

interface NoteEditorProps {
  content: string;
  editable: boolean;
  onBlurSave: (html: string) => void;
  /**
   * Sauvegarde continue pendant la frappe (debouncée) — ne ferme pas
   * l'édition, contrairement à onBlurSave. Alimente l'indicateur ●/✓.
   */
  onAutoSave?: (html: string) => Promise<void>;
  placeholder?: string;
  className?: string;
  /**
   * Barre d'outils de formatage TOUJOURS visible au-dessus du texte (au lieu
   * de la barre-bulle au survol + barre mobile ancrée au clavier). Demande
   * utilisateur 2026-07-18 : "remettre tous les paramètres d'édition de texte
   * enrichi visibles directement dans la section d'édition". Utilisé par
   * l'édition inline/pop-up du carnet bento.
   */
  showToolbar?: boolean;
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

const AUTOSAVE_DEBOUNCE_MS = 800;

export function NoteEditor({ content, editable, onBlurSave, onAutoSave, placeholder, className, showToolbar = false }: NoteEditorProps) {
  const [saveState, setSaveState] = useState<SaveState>("idle");
  // Barre de formatage mobile : affichée quand l'éditeur est focus sur tactile.
  const [focused, setFocused] = useState(false);
  // Scan OCR d'un panneau → insertion du texte reconnu dans le bloc.
  const [scanFile, setScanFile] = useState<File | null>(null);
  const scanFileRef = useRef<File | null>(null);
  useEffect(() => { scanFileRef.current = scanFile; }, [scanFile]);
  const galleryRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // true tant qu'une UI EXTERNE à l'éditeur est active (sélecteur de fichier
  // natif, puis modale de scan). Pendant ce temps on IGNORE le blur : ouvrir le
  // sélecteur fait perdre le focus à la fenêtre, et au tactile (iPad) le tap
  // sur « Galerie » blurait l'éditeur → fin de l'édition inline → NoteEditor
  // démonté avec ses <input type=file> (le fichier choisi n'arrivait jamais),
  // voire suppression d'un bloc NEUF encore vide (audit 2026-12-08).
  const externalUiRef = useRef(false);
  const onScanPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) setScanFile(f); // externalUiRef reste levé pendant la modale de scan
    else endExternalUi();
  };
  const isTouch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  const debounceRef = useRef<number | null>(null);
  const savedFadeRef = useRef<number | null>(null);
  // Lecteur du HTML en attente de sauvegarde. Tant qu'il est non-null, une
  // écriture est due : le démontage doit la DÉCLENCHER (et non l'annuler),
  // sinon jusqu'à 800 ms de frappe partent à la poubelle dès qu'on quitte la
  // page — c'est la cause de la perte de modifications signalée (2026-08-05).
  const pendingHtmlRef = useRef<(() => string) | null>(null);
  // Refs pour lire les callbacks/état à jour depuis les handlers Tiptap
  // (figés à la création de l'instance, cf. pièges useEditor plus bas).
  const onAutoSaveRef = useRef(onAutoSave);
  onAutoSaveRef.current = onAutoSave;

  const scheduleAutoSave = (getHtml: () => string) => {
    if (!onAutoSaveRef.current) return;
    setSaveState("dirty");
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    pendingHtmlRef.current = getHtml;
    debounceRef.current = window.setTimeout(async () => {
      const html = getHtml();
      pendingHtmlRef.current = null;
      // Un bloc momentanément vide ne se sauvegarde pas en continu — la
      // décision vide→suppression appartient au blur.
      if (!html.replace(/<[^>]*>/g, "").trim()) return;
      setSaveState("saving");
      try {
        await onAutoSaveRef.current?.(html);
        setSaveState("saved");
        if (savedFadeRef.current) window.clearTimeout(savedFadeRef.current);
        savedFadeRef.current = window.setTimeout(() => setSaveState("idle"), 1600);
      } catch {
        setSaveState("error");
      }
    }, AUTOSAVE_DEBOUNCE_MS);
  };

  // Envoie TOUT DE SUITE la sauvegarde en attente (au lieu d'attendre la fin
  // du debounce). `onAutoSave` persiste via un fetch `keepalive` côté carnet →
  // la requête aboutit même si le document est en train d'être déchargé.
  const flushPendingRef = useRef<(alive: boolean) => void>(() => {});
  const flushPending = (alive: boolean) => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    const getHtml = pendingHtmlRef.current;
    pendingHtmlRef.current = null;
    if (!getHtml || !onAutoSaveRef.current) return;
    const html = getHtml();
    if (!html.replace(/<[^>]*>/g, "").trim()) return;
    const p = onAutoSaveRef.current(html);
    if (!alive) { void p.catch(() => {}); return; }
    setSaveState("saving");
    p.then(() => setSaveState("saved"), () => setSaveState("error"));
  };
  useEffect(() => { flushPendingRef.current = flushPending; });

  // Au démontage (navigation vers la visionneuse…), on FLUSHE la sauvegarde
  // en attente au lieu de l'annuler.
  useEffect(() => () => {
    if (savedFadeRef.current) window.clearTimeout(savedFadeRef.current);
    flushPendingRef.current(false);
  }, []);

  // …et aussi quand la page passe en arrière-plan ou se ferme : le démontage
  // React n'a PAS lieu à la fermeture d'onglet, ni quand on change d'app sur
  // iPhone (la page est gelée puis souvent tuée) → les 800 dernières ms de
  // frappe étaient perdues (audit 2026-12-08).
  useEffect(() => {
    const onHide = () => flushPendingRef.current(true);
    const onVis = () => { if (document.visibilityState === "hidden") onHide(); };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // Fin d'édition : sauvegarde (ou suppression si vide, décidée par le parent).
  const onBlurSaveRef = useRef(onBlurSave);
  useEffect(() => { onBlurSaveRef.current = onBlurSave; });
  const endEdit = (html: string) => {
    // Le blur prend la main : annule l'auto-save en attente pour ne pas
    // sauvegarder après coup un contenu que le blur a pu supprimer (vide).
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    pendingHtmlRef.current = null; // plus rien en attente : le blur sauvegarde
    setSaveState("idle");
    onBlurSaveRef.current(html);
  };

  // Extension par instance — useMemo sans deps (pas d'options dynamiques).
  const extensions = useMemo(() => [...BASE_EXTENSIONS, SlashCommand], []);

  const editor = useEditor({
    extensions,
    content,
    editable,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: cn("note-prose text-sm leading-relaxed cursor-text focus:outline-none min-h-[1.5rem]", className),
      },
      handleKeyDown: (view, event) => {
        if (event.key === "Escape") {
          (view.dom as HTMLElement).blur();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => scheduleAutoSave(() => e.getHTML()),
    onFocus: () => setFocused(true),
    onBlur: ({ editor: e, event }) => {
      setFocused(false);
      // Sélecteur de fichier / scan en cours : ce blur n'est pas une fin
      // d'édition (cf. externalUiRef).
      if (externalUiRef.current) return;
      // Focus passé à un contrôle de NOTRE barre (navigation clavier) : on
      // reste en édition — la fin d'édition sera détectée quand le focus
      // quittera tout le composant (onBlur du conteneur, plus bas).
      const next = (event as FocusEvent | undefined)?.relatedTarget as Node | null;
      if (next && rootRef.current?.contains(next)) return;
      endEdit(e.getHTML());
    },
  });

  // Ouverture d'une UI externe (sélecteur de fichier natif) depuis la barre.
  const openPicker = (ref: React.RefObject<HTMLInputElement | null>) => {
    externalUiRef.current = true;
    ref.current?.click();
  };
  // Fin de l'UI externe : on rend le focus à l'éditeur pour que l'édition
  // continue (et que le prochain blur termine normalement).
  const endExternalUi = () => {
    externalUiRef.current = false;
    if (editor && !editor.isDestroyed) editor.commands.focus("end");
  };

  // Annulation du sélecteur sans fichier : l'événement `cancel` n'existe pas
  // partout (vieux Safari). Filet : au prochain retour du focus sur la fenêtre,
  // ou au prochain appui ailleurs dans la page, on relâche le verrou si aucune
  // modale de scan n'a pris le relais. Si l'appui a lieu HORS de l'éditeur, on
  // termine l'édition comme l'aurait fait le blur ignoré.
  useEffect(() => {
    if (!editable) return;
    const release = (target: EventTarget | null) => {
      if (!externalUiRef.current || scanFileRef.current) return;
      externalUiRef.current = false;
      if (!editor || editor.isDestroyed) return;
      const inside = target instanceof Node && rootRef.current?.contains(target);
      if (!inside && !editor.isFocused) endEdit(editor.getHTML());
    };
    const onWinFocus = () => window.setTimeout(() => {
      if (externalUiRef.current && !scanFileRef.current) endExternalUi();
    }, 400);
    const onDocPointer = (e: PointerEvent) => release(e.target);
    window.addEventListener("focus", onWinFocus);
    document.addEventListener("pointerdown", onDocPointer, true);
    const inputs = [galleryRef.current, cameraRef.current];
    const onCancel = () => endExternalUi();
    inputs.forEach((i) => i?.addEventListener("cancel", onCancel));
    return () => {
      window.removeEventListener("focus", onWinFocus);
      document.removeEventListener("pointerdown", onDocPointer, true);
      inputs.forEach((i) => i?.removeEventListener("cancel", onCancel));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable, editor]);

  // Le carnet peut réordonner l'item en dehors de l'édition (isEditing bascule
  // dans le parent) : resynchronise l'éditeur si `editable` change de valeur.
  useEffect(() => {
    if (!editor || editor.isEditable === editable) return;
    editor.setEditable(editable);
  }, [editable, editor]);

  // Autofocus à l'entrée en édition. Avec `immediatelyRender: false`,
  // l'éditeur n'existe PAS au premier rendu : l'ancien effet (deps [editable])
  // tournait avec editor=null et ne se relançait jamais → bloc neuf sans
  // curseur (audit 2026-12-08). On attend l'instance, une seule fois par
  // passage en édition, et une frame pour que la vue soit montée.
  const autoFocusedRef = useRef<unknown>(null);
  useEffect(() => {
    if (!editable) { autoFocusedRef.current = null; return; }
    if (!editor || autoFocusedRef.current === editor) return;
    autoFocusedRef.current = editor;
    const raf = requestAnimationFrame(() => {
      if (!editor.isDestroyed) editor.chain().focus("end").run();
    });
    return () => cancelAnimationFrame(raf);
  }, [editable, editor]);

  // Resynchronise l'affichage si `content` change de l'extérieur (ex. après
  // sauvegarde) sans écraser une saisie en cours.
  useEffect(() => {
    if (!editor || editable || editor.getHTML() === content) return;
    editor.commands.setContent(content, { emitUpdate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, editable, editor]);

  // Bouton « Terminé » (tactile) : pas de touche Échap sur le clavier virtuel
  // de l'iPad, et taper « à côté » n'est pas évident — il fallait un moyen
  // explicite de quitter l'édition inline (audit 2026-12-08).
  const finish = () => {
    if (!editor) return;
    externalUiRef.current = false;
    if (editor.isFocused) (editor.view.dom as HTMLElement).blur(); // → onBlur → endEdit
    else endEdit(editor.getHTML());
  };

  if (!editor) return null;

  return (
    <div
      ref={rootRef}
      className={cn("flex-1 min-w-0 relative", editable ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]")}
      // Le focus quitte un contrôle de la barre (atteint au clavier) pour
      // sortir du composant → fin d'édition, comme un blur de l'éditeur. Les
      // blurs de l'éditeur lui-même sont traités par Tiptap (onBlur ci-dessus).
      onBlur={(e) => {
        if (!editable || externalUiRef.current) return;
        if (editor.view.dom.contains(e.target as Node)) return;
        const next = e.relatedTarget as Node | null;
        if (next && rootRef.current?.contains(next)) return;
        endEdit(editor.getHTML());
      }}
    >
      {/* Barre d'outils persistante — DESKTOP uniquement. Sur mobile elle
          ferait doublon avec la barre ancrée au-dessus du clavier
          (MobileFormatBar), qui est bien plus accessible au pouce pendant la
          frappe (retour utilisateur 2026-07-18). */}
      {editable && showToolbar && !isTouch && (
        <div
          className="flex items-center gap-0.5 mb-2 pb-2 border-b border-[var(--border-subtle)] flex-wrap"
          onMouseDown={(e) => e.preventDefault()}
        >
          <BubbleButtons editor={editor} />
        </div>
      )}

      {/* Scan OCR d'un panneau — récupère tout le texte d'un panneau d'expo et
          l'insère dans le bloc (miroir de l'OCR cartel/photo). Galerie + Photo. */}
      {editable && (
        // onPointerDown + preventDefault (et plus seulement onMouseDown) : au
        // tactile, mousedown n'arrive qu'APRÈS le blur — le tap fermait
        // l'édition avant d'ouvrir quoi que ce soit (audit 2026-12-08).
        <div className="flex items-center gap-1.5 mb-2" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
          <button
            type="button"
            onPointerDown={() => { externalUiRef.current = true; }}
            onClick={() => openPicker(galleryRef)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
          >
            <ImagePlus size={13} strokeWidth={2} /> Galerie
          </button>
          <button
            type="button"
            onPointerDown={() => { externalUiRef.current = true; }}
            onClick={() => openPicker(cameraRef)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
          >
            <ScanText size={13} strokeWidth={2} /> Scanner un panneau
          </button>
          {isTouch && (
            <button
              type="button"
              onClick={finish}
              className="ml-auto flex items-center gap-1.5 px-3 py-1.5 min-h-9 text-[11px] rounded-lg bg-[var(--text-primary)] text-[var(--bg-base)] font-medium"
            >
              <CheckCheck size={13} strokeWidth={2} /> Terminé
            </button>
          )}
          <input ref={galleryRef} type="file" accept="image/*" onChange={onScanPick} className="hidden" />
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={onScanPick} className="hidden" />
        </div>
      )}
      {scanFile && (
        <CartelScanModal
          file={scanFile}
          title="Scanner le panneau"
          actionLabel="Extraire le texte"
          hint="Cadre le texte du panneau puis « Extraire » — la photo n'est pas conservée."
          onCancel={() => { setScanFile(null); endExternalUi(); }}
          onResultRaw={(raw) => {
            setScanFile(null);
            externalUiRef.current = false;
            const html = rawTextToHtml(raw);
            if (html) editor.chain().focus("end").insertContent(html).run();
            else editor.commands.focus("end");
          }}
        />
      )}

      {/* Hint façon Notion sur bloc vide en édition — remplace la toolbar
          statique comme point de découverte des types de texte. */}
      {editable && editor.isEmpty && !showToolbar && (
        <span className="pointer-events-none absolute top-0 left-0 text-sm italic text-[var(--text-tertiary)]">
          Écris, ou tape «&nbsp;/&nbsp;» pour insérer un titre ou une liste…
        </span>
      )}

      <EditorContent editor={editor} />
      {!editable && editor.isEmpty && placeholder && (
        <span className="text-[var(--text-tertiary)] italic text-sm">{placeholder}</span>
      )}

      {editable && (
        <>
          {/* Desktop : toolbar fantôme au surlignage. Sur tactile on la masque
              (surlignage peu fiable) au profit de la barre ancrée au clavier —
              sinon les deux barres font DOUBLON. */}
          {!isTouch && (
            <BubbleMenu
              editor={editor}
              className="flex items-center gap-0.5 px-1 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-default)] shadow-2xl"
            >
              <BubbleButtons editor={editor} />
            </BubbleMenu>
          )}

          {/* Mobile : barre de formatage ancrée au-dessus du clavier (le
              surlignage-pour-formater est peu fiable au tactile). */}
          {isTouch && focused && <MobileFormatBar editor={editor} />}

          {/* Indicateur d'auto-save — même vocabulaire ●/✓ que MetadataPanel */}
          <span className="absolute -top-1 right-0 text-[10px] select-none" aria-live="polite">
            {saveState === "dirty" && <span className="text-[var(--text-tertiary)]">●</span>}
            {saveState === "saving" && <span className="text-[var(--text-tertiary)] animate-pulse">●</span>}
            {saveState === "saved" && <span className="text-[var(--accent)] inline-flex items-center"><Check size={12} strokeWidth={2.5} /></span>}
            {saveState === "error" && <span className="text-red-400">⚠ non sauvegardé</span>}
          </span>
        </>
      )}
    </div>
  );
}

// Boutons de formatage — le module texte unique réunit titre/paragraphe/
// citation (2026-07-18) : ils sont ici des options de formatage.
function BubbleButtons({ editor }: { editor: NonNullable<ReturnType<typeof useEditor>> }) {
  const buttons: { label: string; title: string; active: boolean; onClick: () => void }[] = [
    { label: "Titre", title: "Titre", active: editor.isActive("heading", { level: 1 }), onClick: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { label: "S-titre", title: "Sous-titre", active: editor.isActive("heading", { level: 2 }), onClick: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: "¶", title: "Paragraphe", active: editor.isActive("paragraph"), onClick: () => editor.chain().focus().setParagraph().run() },
    { label: "B", title: "Gras", active: editor.isActive("bold"), onClick: () => editor.chain().focus().toggleBold().run() },
    { label: "I", title: "Italique", active: editor.isActive("italic"), onClick: () => editor.chain().focus().toggleItalic().run() },
    { label: "❝", title: "Citation", active: editor.isActive("blockquote"), onClick: () => editor.chain().focus().toggleBlockquote().run() },
    { label: "•", title: "Liste à puces", active: editor.isActive("bulletList"), onClick: () => editor.chain().focus().toggleBulletList().run() },
    { label: "1.", title: "Liste numérotée", active: editor.isActive("orderedList"), onClick: () => editor.chain().focus().toggleOrderedList().run() },
  ];
  return (
    <span className="contents">
      {buttons.map((b) => (
        <button
          key={b.label}
          type="button"
          title={b.title}
          aria-label={b.title}
          aria-pressed={b.active}
          // Activation CLAVIER (Entrée/Espace sur le bouton atteint au Tab) :
          // un clic clavier a `detail === 0`, le pointeur passe déjà par
          // onPointerDown ci-dessous — pas de double exécution (audit 2026-12-08).
          onClick={(e) => { if (e.detail === 0) b.onClick(); }}
          // Action déclenchée sur pointerDown, PAS onClick : sur tactile, le
          // simple fait de toucher le bouton retire le focus de l'éditeur
          // (blur → sauvegarde/fermeture) avant qu'un onClick n'ait lieu, donc
          // les boutons de format ne faisaient rien sur mobile (bug
          // 2026-07-18). preventDefault ici préserve le focus/la sélection et
          // couvre souris + tactile ; on exécute la commande dans la foulée.
          onPointerDown={(e) => { e.preventDefault(); b.onClick(); }}
          className={cn(
            "w-8 h-8 md:w-7 md:h-7 flex items-center justify-center rounded text-sm md:text-[11px] font-medium transition-colors",
            b.active
              ? "bg-[var(--text-primary)] text-[var(--bg-base)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
          )}
        >
          {b.label}
        </button>
      ))}
    </span>
  );
}
