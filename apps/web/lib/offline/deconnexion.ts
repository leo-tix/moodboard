"use client";

import { quitterCompte, sessionDuNavigateur, suspendreSession } from "./compte";
import { listLocalVisits } from "./localVisits";
import { listerInterrompus } from "./memos";
import { listerModifs } from "./modifs";
import { countPending } from "./outbox";

const s = (n: number) => (n > 1 ? "s" : "");

/** Ce que l'appareil garde encore et que le serveur n'a pas, en toutes lettres.
 *  `null` : tout est parti. */
export async function resteAEnvoyer(): Promise<string | null> {
  const [captures, visites, modifs, memos] = await Promise.all([
    countPending(), listLocalVisits(), listerModifs(), listerInterrompus(),
  ]);
  const v = visites.filter((x) => x.syncState !== "synced").length;
  const morceaux = [
    v > 0 && `${v} visite${s(v)}`,
    captures > 0 && `${captures} capture${s(captures)}`,
    modifs.length > 0 && `${modifs.length} modification${s(modifs.length)}`,
    memos.length > 0 && `${memos.length} mémo${s(memos.length)} interrompu${s(memos.length)}`,
  ].filter(Boolean);
  return morceaux.length ? morceaux.join(", ") : null;
}

/**
 * Déconnecte, puis retire de l'appareil les copies de ce qui est en ligne. Ce
 * qui n'est pas envoyé reste, invisible des autres comptes. `sortir` rend
 * l'heure du serveur. `false` : l'utilisateur s'est ravisé.
 */
export async function seDeconnecter(sortir: () => Promise<number>): Promise<boolean> {
  const reste = await resteAEnvoyer().catch(() => null);
  if (reste && !window.confirm(
    `Pas encore envoyé : ${reste}.\n\nCe sera gardé sur cet appareil, sans être montré à un autre compte, et partira quand tu te reconnecteras ici. Se déconnecter quand même ?`,
  )) return false;
  const reprendre = await suspendreSession();
  try {
    let vu = await sortir();
    // Toute page demandée renouvelle le cookie de session : une réponse encore en
    // route pendant la sortie reconnectait aussitôt. On vérifie, et on ressort.
    for (let i = 0; i < 4; i++) {
      await new Promise((ok) => setTimeout(ok, 400));
      if ((await sessionDuNavigateur()).etat !== "ok") break;
      vu = await sortir();
    }
    await quitterCompte(vu).catch(() => {});
  } finally {
    reprendre();
  }
  // Vraie navigation : rien de ce compte ne reste en mémoire dans l'onglet.
  window.location.assign("/login");
  return true;
}
