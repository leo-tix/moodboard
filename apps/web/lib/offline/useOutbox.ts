"use client";

import { useEffect, useState } from "react";
import {
  ensureAutoFlush,
  listPending,
  sessionExpiree,
  subscribeOutbox,
  type OutboxItem,
} from "./outbox";
import { listerModifs, type Modif } from "./modifs";
import { ecouter } from "./signal";
import { useServerReachable } from "./useServerReachable";

// Suit la file de capture hors ligne pour une visite donnée (ou toutes si
// omise). Installe les déclencheurs de resync au montage et se re-rend à chaque
// changement de file. Expose aussi l'état « en ligne » pour l'affichage — par
// la sonde EFFECTIVE du serveur, pas `navigator.onLine` qui affirme « en
// ligne » sur un wifi de musée sans accès réel (audit 2026-12-08).
export function useOutbox(visitId?: string) {
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [expiree, setExpiree] = useState(false);
  const joignable = useServerReachable();
  // `null` = première sonde pas encore revenue : on n'affirme pas « hors ligne ».
  const online = joignable !== false;

  useEffect(() => {
    ensureAutoFlush();

    let cancelled = false;
    const refresh = () => {
      listPending(visitId)
        .then((list) => {
          if (cancelled) return;
          setItems(list);
          setExpiree(sessionExpiree());
        })
        .catch(() => {});
    };
    refresh();
    const unsub = subscribeOutbox(refresh);

    return () => {
      cancelled = true;
      unsub();
    };
  }, [visitId]);

  return { items, count: items.length, online, sessionExpiree: expiree };
}

/** Modifications du carnet pas encore confirmées par le serveur. */
export function useModifs(visitId: string): Modif[] {
  const [modifs, setModifs] = useState<Modif[]>([]);
  useEffect(() => {
    let vivant = true;
    const relire = () => { listerModifs(visitId).then((l) => { if (vivant) setModifs(l); }).catch(() => {}); };
    relire();
    const stop = ecouter("modifs", relire);
    return () => { vivant = false; stop(); };
  }, [visitId]);
  return modifs;
}
