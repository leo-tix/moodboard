"use client";

import { useEffect, useState } from "react";
import {
  ensureAutoFlush,
  listPending,
  subscribeOutbox,
  type OutboxItem,
} from "./outbox";
import { useServerReachable } from "./useServerReachable";

// Suit la file de capture hors ligne pour une visite donnée (ou toutes si
// omise). Installe les déclencheurs de resync au montage et se re-rend à chaque
// changement de file. Expose aussi l'état « en ligne » pour l'affichage — par
// la sonde EFFECTIVE du serveur, pas `navigator.onLine` qui affirme « en
// ligne » sur un wifi de musée sans accès réel (audit 2026-12-08).
export function useOutbox(visitId?: string) {
  const [items, setItems] = useState<OutboxItem[]>([]);
  const joignable = useServerReachable();
  // `null` = première sonde pas encore revenue : on n'affirme pas « hors ligne ».
  const online = joignable !== false;

  useEffect(() => {
    ensureAutoFlush();

    let cancelled = false;
    const refresh = () => {
      listPending(visitId)
        .then((list) => {
          if (!cancelled) setItems(list);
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

  return { items, count: items.length, online };
}
