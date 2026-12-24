// « Quelque chose a changé dans le stockage local » — pour CET onglet et pour
// les autres. Sans le second volet, deux onglets ouverts sur la même visite
// divergeaient : une photo prise dans l'un restait invisible dans l'autre.

export type Canal = "file" | "visites" | "modifs" | "apercus" | "instantanes" | "memos";

const abonnes = new Map<Canal, Set<() => void>>();
let radio: BroadcastChannel | null = null;

function diffuser(canal: Canal) {
  for (const fn of [...(abonnes.get(canal) ?? [])]) {
    // Un abonné défaillant ne doit pas casser les autres.
    try { fn(); } catch { /* ignoré */ }
  }
}

function ouvrirRadio(): BroadcastChannel | null {
  if (radio || typeof window === "undefined" || typeof BroadcastChannel === "undefined") return radio;
  try {
    radio = new BroadcastChannel("moodboard-hors-ligne");
    radio.onmessage = (e) => diffuser(e.data as Canal);
  } catch { /* indisponible : l'onglet reste cohérent avec lui-même */ }
  return radio;
}

export function signaler(canal: Canal): void {
  diffuser(canal);
  try { ouvrirRadio()?.postMessage(canal); } catch { /* idem */ }
}

export function ecouter(canal: Canal, fn: () => void): () => void {
  ouvrirRadio();
  if (!abonnes.has(canal)) abonnes.set(canal, new Set());
  abonnes.get(canal)!.add(fn);
  return () => { abonnes.get(canal)?.delete(fn); };
}
