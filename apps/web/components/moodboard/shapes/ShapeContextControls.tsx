"use client";

// Réglages d'une forme / d'une ligne SÉLECTIONNÉE, insérés dans la barre
// contextuelle (ContextualToolbar). Les réglages secondaires sont regroupés
// dans des popovers pour que la barre tienne sur tablette et téléphone.

import { ArrowLeftRight, Type } from "lucide-react";
import type { LinearElement, ShapeElement } from "@/lib/moodboard/types";
import {
  ArrowheadIcon,
  ArrowheadPicker,
  ColorField,
  Field,
  RoutePicker,
  Segmented,
  ShapeIcon,
  ShapeKindPicker,
  SliderField,
  StrokeStylePicker,
  ToolbarPopover,
  WidthIcon,
  WidthPicker,
} from "./ShapeStyleControls";

type Patch = Record<string, unknown>;

function Divider({ touch }: { touch: boolean }) {
  return <div className={`bg-[var(--border-subtle)] flex-shrink-0 w-px ${touch ? "h-6 mx-1" : "h-3 mx-0.5"}`} />;
}

export function ShapeContextControls({
  el, onPatch, touch, onEditLabel,
}: {
  el: ShapeElement;
  onPatch: (patch: Patch) => void;
  touch: boolean;
  /** Ouvre l'édition du texte de la forme (absent → bouton masqué). */
  onEditLabel?: () => void;
}) {
  const isPoly = el.shape !== "rectangle" && el.shape !== "ellipse";
  const maxRadius = Math.max(0, Math.round(Math.min(200, el.w / 2, el.h / 2)));
  return (
    <>
      <ColorField title="Remplissage" value={el.fillColor} allowNone touch={touch} onChange={(v) => onPatch({ fillColor: v })} />
      <ColorField title="Couleur du contour" value={el.strokeColor} touch={touch} onChange={(v) => onPatch({ strokeColor: v })} />
      <ToolbarPopover touch={touch} title="Contour" icon={<WidthIcon width={Math.max(1, el.strokeWidth)} />}>
        <Field label="Épaisseur">
          <WidthPicker touch={touch} min={0} value={el.strokeWidth} onChange={(v) => onPatch({ strokeWidth: v })} />
        </Field>
        <Field label="Style">
          <StrokeStylePicker touch={touch} value={el.strokeStyle} onChange={(v) => onPatch({ strokeStyle: v })} />
        </Field>
        {el.shape === "rectangle" && (
          <SliderField
            touch={touch}
            label="Rayon des coins"
            value={Math.min(el.cornerRadius ?? 0, maxRadius)}
            min={0}
            max={maxRadius}
            onChange={(v) => onPatch({ cornerRadius: v })}
          />
        )}
        {isPoly && (
          <Field label="Angles">
            <Segmented
              label="Angles"
              touch={touch}
              options={["sharp", "round"] as const}
              value={(el.cornerRadius ?? 0) > 0 ? "round" : "sharp"}
              onChange={(v) => onPatch({ cornerRadius: v === "round" ? 8 : 0 })}
              render={(v) => ({
                icon: <span className="text-[11px] px-1">{v === "round" ? "Arrondis" : "Vifs"}</span>,
                title: v === "round" ? "Angles arrondis" : "Angles vifs",
              })}
            />
          </Field>
        )}
      </ToolbarPopover>
      <ToolbarPopover touch={touch} title="Changer de forme" icon={<ShapeIcon shape={el.shape} size={14} />}>
        <ShapeKindPicker touch={touch} value={el.shape} onChange={(v) => onPatch({ shape: v })} />
      </ToolbarPopover>
      {onEditLabel && (
        el.label ? (
          <ToolbarPopover touch={touch} title="Texte de la forme" active icon={<Type size={13} strokeWidth={1.75} />}>
            <button
              type="button"
              onClick={onEditLabel}
              className={`rounded-md border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)] ${touch ? "h-11 text-sm" : "h-7 text-xs"}`}
            >
              Modifier le texte
            </button>
            <Field label="Couleur du texte">
              <ColorField title="Couleur du texte" touch={touch} value={el.labelColor ?? "#ffffff"} onChange={(v) => onPatch({ labelColor: v })} />
            </Field>
            <SliderField
              touch={touch}
              label="Taille"
              value={el.fontSize ?? 14}
              min={8}
              max={96}
              onChange={(v) => onPatch({ fontSize: v })}
            />
          </ToolbarPopover>
        ) : (
          <button
            type="button"
            title="Ajouter du texte dans la forme (double-clic)"
            aria-label="Ajouter du texte dans la forme"
            onClick={onEditLabel}
            className={`rounded transition-colors flex items-center justify-center flex-shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] ${
              touch ? "min-w-[44px] h-[44px] px-2" : "min-w-[22px] h-[22px] px-1"
            }`}
          >
            <Type size={13} strokeWidth={1.75} />
          </button>
        )
      )}
      <Divider touch={touch} />
    </>
  );
}

export function LinearContextControls({
  el, onPatch, touch,
}: {
  el: LinearElement;
  onPatch: (patch: Patch) => void;
  touch: boolean;
}) {
  return (
    <>
      <ColorField title="Couleur du trait" value={el.strokeColor} touch={touch} onChange={(v) => onPatch({ strokeColor: v })} />
      <ToolbarPopover touch={touch} title="Trait" icon={<WidthIcon width={el.strokeWidth} />}>
        <Field label="Épaisseur">
          <WidthPicker touch={touch} value={el.strokeWidth} onChange={(v) => onPatch({ strokeWidth: v })} />
        </Field>
        <Field label="Style">
          <StrokeStylePicker touch={touch} value={el.strokeStyle} onChange={(v) => onPatch({ strokeStyle: v })} />
        </Field>
        <Field label="Tracé">
          <RoutePicker touch={touch} value={el.route ?? "straight"} onChange={(v) => onPatch({ route: v })} />
        </Field>
      </ToolbarPopover>
      <ToolbarPopover
        touch={touch}
        title="Pointes de flèche"
        icon={<ArrowheadIcon kind={el.endArrowhead === "none" ? "arrow" : el.endArrowhead} side="end" />}
        active={el.startArrowhead !== "none" || el.endArrowhead !== "none"}
      >
        <Field label="Départ">
          <ArrowheadPicker side="start" touch={touch} value={el.startArrowhead} onChange={(v) => onPatch({ startArrowhead: v })} />
        </Field>
        <Field label="Arrivée">
          <ArrowheadPicker side="end" touch={touch} value={el.endArrowhead} onChange={(v) => onPatch({ endArrowhead: v })} />
        </Field>
        <button
          type="button"
          onClick={() => onPatch({ startArrowhead: el.endArrowhead, endArrowhead: el.startArrowhead })}
          className={`flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)] ${touch ? "h-11 text-sm" : "h-7 text-xs"}`}
        >
          <ArrowLeftRight size={13} strokeWidth={1.75} /> Inverser les pointes
        </button>
      </ToolbarPopover>
      <Divider touch={touch} />
    </>
  );
}
