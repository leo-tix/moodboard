"use client";

import { Component, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { spanStyle, type TileWidth } from "@/lib/visits/bentoSpans";

// Barrière d'erreur PAR TUILE (audit 2026-12-08) : une donnée inattendue dans
// une seule tuile (contenu corrompu, champ manquant après une migration…)
// faisait tomber TOUT le carnet sur l'écran d'erreur global. Désormais seule la
// tuile fautive est remplacée par un petit encart, le reste reste utilisable.
// React n'offre les error boundaries qu'en composant classe.
interface Props {
  w: TileWidth;
  h: number;
  /** Séparateur : pleine largeur, comme la tuile qu'il remplace. */
  fullWidth?: boolean;
  children: ReactNode;
}

interface State {
  failed: boolean;
}

export class TileErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("[carnet] tuile en erreur", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const style = this.props.fullWidth ? { gridColumn: "1 / -1", gridRow: "span 1" } : spanStyle(this.props.w, this.props.h);
    return (
      <div
        role="alert"
        style={style}
        className="rounded-[20px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/60 flex flex-col items-center justify-center gap-1.5 p-4 text-center"
      >
        <TriangleAlert size={16} strokeWidth={2} className="text-[var(--text-secondary)]" />
        <p className="text-xs text-[var(--text-secondary)]">Cette tuile n&apos;a pas pu s&apos;afficher</p>
        <button
          type="button"
          onClick={() => this.setState({ failed: false })}
          className="text-[11px] text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
        >
          Réessayer
        </button>
      </div>
    );
  }
}
