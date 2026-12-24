"use server";

import { signOut } from "@/auth";

/** Ferme la session. Rend l'heure du serveur : l'appareil y range la date de
 *  sortie du compte (lib/offline/compte.ts). La redirection est faite par
 *  l'appelant, une fois les copies locales effacées. */
export async function logout(): Promise<number> {
  await signOut({ redirect: false });
  return Date.now();
}
