"use client";

import { useEffect, useState } from "react";

// Place sur l'appareil. On prévient AVANT que ce soit plein ; on n'efface
// jamais une capture non envoyée pour en faire (docs/carnet-hors-ligne.md §10).

export interface EtatStockage {
  usage: number;
  quota: number;
  persistant: boolean;
  /** Bientôt plus de place pour de nouvelles photos. */
  presquePlein: boolean;
}

const RESERVE = 150 * 1048576; // ~100 photos

export const estPresquePlein = (usage: number, quota: number): boolean =>
  quota > 0 && (quota - usage < RESERVE || usage / quota > 0.9);

/** Demande au navigateur de ne jamais évincer nos données. Sans cela, Safari
 *  efface tout au bout de 7 jours sans visite. Il peut refuser sans le dire. */
export async function demanderPersistance(): Promise<void> {
  try {
    if (!(await navigator.storage?.persisted?.())) await navigator.storage?.persist?.();
  } catch { /* API absente */ }
}

export async function etatStockage(): Promise<EtatStockage | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (!e) return null;
    const usage = e.usage ?? 0;
    const quota = e.quota ?? 0;
    return {
      usage, quota,
      persistant: (await navigator.storage.persisted?.()) ?? false,
      presquePlein: estPresquePlein(usage, quota),
    };
  } catch {
    return null;
  }
}

export function useStockage(): EtatStockage | null {
  const [etat, setEtat] = useState<EtatStockage | null>(null);
  useEffect(() => {
    let vivant = true;
    const lire = () => { void etatStockage().then((e) => { if (vivant) setEtat(e); }); };
    lire();
    const iv = setInterval(lire, 60_000);
    return () => { vivant = false; clearInterval(iv); };
  }, []);
  return etat;
}
