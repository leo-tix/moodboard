"use client";

import { useSyncExternalStore } from "react";

// Nombre de photos À L'ÉCRAN du carnet, pour l'en-tête. Le compte du serveur
// ignore ce qui attend sur l'appareil : hors ligne, « 0 » à côté d'un carnet
// rempli laissait croire que rien n'était pris.
const comptes = new Map<string, number>();
const abonnes = new Set<() => void>();
const abonner = (f: () => void) => { abonnes.add(f); return () => { abonnes.delete(f); }; };

/** `null` quand le carnet se ferme : le compte du serveur reprend la main. */
export function publierCompteImages(visitId: string, n: number | null) {
  if (n === null) comptes.delete(visitId); else comptes.set(visitId, n);
  abonnes.forEach((f) => f());
}

export function useCompteImages(visitId: string, serveur: number): number {
  return useSyncExternalStore(abonner, () => comptes.get(visitId) ?? serveur, () => serveur);
}
