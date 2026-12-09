/**
 * Fusion d'une « session » d'historique en UNE entrée.
 *
 * Usage : le nuage 3D. On mémorise l'entrée de tête à l'ouverture (l'ancre),
 * puis chaque ajout empile normalement ; à la fermeture, tout ce qui a été
 * empilé après l'ancre est remplacé par le seul état final. Un Ctrl+Z ramène
 * alors directement à l'état d'avant l'ouverture.
 *
 * L'ancre est repérée par RÉFÉRENCE et non par indice : l'historique est
 * plafonné (les entrées anciennes tombent par le début), un indice mémorisé
 * à l'ouverture pourrait donc avoir glissé.
 *
 * Renvoie null quand il n'y a rien à fusionner (aucun ajout, ancre tombée de
 * l'historique, ou annulation revenue avant l'ancre pendant la session).
 */
export function fusionnerSession<T>(
  historique: T[],
  indice: number,
  ancre: T,
): { historique: T[]; indice: number } | null {
  const ia = historique.indexOf(ancre);
  if (ia < 0 || indice <= ia + 1) return null;
  return {
    historique: [...historique.slice(0, ia + 1), historique[indice]],
    indice: ia + 1,
  };
}
