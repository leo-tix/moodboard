// Place d'une capture dans le carnet : celle de sa PRISE, pas de son arrivée
// (docs/capture-visite.md, « Ordre »). Fonctions pures, testées.

interface Datee { prisLe?: number }

/**
 * Insère AVANT la première tuile prise après elle, sinon à la fin. Une tuile
 * sans date (ancienne, ou déplacée depuis un vieux carnet) n'est pas un repère.
 */
export function insererParPrisLe<T extends Datee>(liste: readonly T[], tuile: T): T[] {
  const { prisLe } = tuile;
  const i = prisLe === undefined
    ? -1
    : liste.findIndex((t) => t.prisLe !== undefined && t.prisLe > prisLe);
  return i === -1 ? [...liste, tuile] : [...liste.slice(0, i), tuile, ...liste.slice(i)];
}

export function insererToutes<T extends Datee>(liste: readonly T[], ajouts: readonly T[]): T[] {
  return ajouts.reduce<T[]>((l, t) => insererParPrisLe(l, t), [...liste]);
}

/**
 * Fond des tuiles ordonnées sur l'appareil dans une disposition existante, sans
 * toucher à celle-ci. Chaque nouvelle tuile se range derrière la tuile qui la
 * précède sur l'appareil quand celle-ci est déjà placée — l'arrangement voulu
 * hors ligne est respecté même si la visite part en plusieurs fois —, sinon à
 * sa date de prise.
 */
export function fondreDisposition<T extends Datee>(
  existante: readonly T[],
  locales: readonly T[],
  cle: (t: T) => string,
): T[] {
  let resultat = [...existante];
  const placees = new Set(existante.map(cle));
  const mesCles = new Set(locales.map(cle));
  locales.forEach((t, i) => {
    if (placees.has(cle(t))) return;
    const precedente = i > 0 ? cle(locales[i - 1]) : null;
    let ou = precedente ? resultat.findIndex((x) => cle(x) === precedente) : -1;
    // Deux visites du même jour fondues en une : ce qui vient d'ailleurs et a
    // été pris entre-temps garde sa place entre les deux.
    while (
      ou !== -1 && ou + 1 < resultat.length && t.prisLe !== undefined &&
      !mesCles.has(cle(resultat[ou + 1])) && (resultat[ou + 1].prisLe ?? Infinity) < t.prisLe
    ) ou++;
    if (ou !== -1) resultat.splice(ou + 1, 0, t);
    else resultat = insererParPrisLe(resultat, t);
    placees.add(cle(t));
  });
  return resultat;
}
