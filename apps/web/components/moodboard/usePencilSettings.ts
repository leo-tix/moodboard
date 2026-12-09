"use client";

/**
 * Réglages du mode dessin (outil, couleur, épaisseur et opacité PAR outil,
 * mode de gomme, couleurs récentes), mémorisés sur l'appareil
 * (localStorage) pour retrouver ses pinceaux d'une session à l'autre.
 */

import { useCallback, useEffect, useState, type SetStateAction } from "react";
import type { EraserMode, PencilTool } from "@/lib/moodboard/types";
import { BRUSHES, ERASER_SIZES, isBrushTool, type BrushTool } from "@/lib/moodboard/brushes";

const STORAGE_KEY = "moodboard:pencil-settings:v1";
const MAX_RECENT = 6;

interface Stored {
  tool: PencilTool;
  color: string;
  sizes: Partial<Record<PencilTool, number>>;
  opacities: Partial<Record<BrushTool, number>>;
  eraserMode: EraserMode;
  recentColors: string[];
}

const DEFAULTS: Stored = {
  tool: "pen",
  color: "#ffffff",
  sizes: {},
  opacities: {},
  eraserMode: "partial",
  recentColors: [],
};

function load(): Stored {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as Partial<Stored>;
    return {
      tool: v.tool === "eraser" || isBrushTool(v.tool) ? v.tool : DEFAULTS.tool,
      color: typeof v.color === "string" && v.color.length < 40 ? v.color : DEFAULTS.color,
      sizes: v.sizes && typeof v.sizes === "object" ? v.sizes : {},
      opacities: v.opacities && typeof v.opacities === "object" ? v.opacities : {},
      eraserMode: v.eraserMode === "stroke" ? "stroke" : "partial",
      recentColors: Array.isArray(v.recentColors)
        ? v.recentColors.filter((c): c is string => typeof c === "string").slice(0, MAX_RECENT)
        : [],
    };
  } catch {
    return DEFAULTS;
  }
}

/** Épaisseur par défaut d'un outil : préréglage « M ». */
function defaultSize(tool: PencilTool): number {
  return tool === "eraser" ? ERASER_SIZES[1] : BRUSHES[tool].sizes[1];
}

export function usePencilSettings() {
  const [state, setState] = useState<Stored>(load);

  useEffect(() => {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* quota / mode privé */ }
  }, [state]);

  const tool = state.tool;
  const size = state.sizes[tool] ?? defaultSize(tool);
  const opacity = isBrushTool(tool) ? (state.opacities[tool] ?? BRUSHES[tool].defaultOpacity) : undefined;

  /** Accepte une valeur ou une fonction (bascule gomme du Pencil Pro). */
  const setTool = useCallback((next: SetStateAction<PencilTool>) => {
    setState((s) => {
      const t = typeof next === "function" ? next(s.tool) : next;
      return t === s.tool ? s : { ...s, tool: t };
    });
  }, []);

  const setColor = useCallback((color: string) => {
    setState((s) => {
      const recentColors = [color, ...s.recentColors.filter((c) => c.toLowerCase() !== color.toLowerCase())].slice(0, MAX_RECENT);
      return { ...s, color, recentColors };
    });
  }, []);

  const setSize = useCallback((value: number) => {
    setState((s) => ({ ...s, sizes: { ...s.sizes, [s.tool]: value } }));
  }, []);

  const setOpacity = useCallback((value: number) => {
    setState((s) => (isBrushTool(s.tool)
      ? { ...s, opacities: { ...s.opacities, [s.tool]: Math.max(0.05, Math.min(1, value)) } }
      : s));
  }, []);

  const setEraserMode = useCallback((eraserMode: EraserMode) => {
    setState((s) => ({ ...s, eraserMode }));
  }, []);

  return {
    tool, setTool,
    color: state.color, setColor,
    size, setSize,
    opacity, setOpacity,
    eraserMode: state.eraserMode, setEraserMode,
    recentColors: state.recentColors,
    /** Rayon de gomme (px écran). */
    eraserRadius: state.sizes.eraser ?? ERASER_SIZES[1],
  };
}
