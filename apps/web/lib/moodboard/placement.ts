export interface Boite {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Premier emplacement LIBRE pour une nouvelle boîte, au plus près d'un point.
 *
 * L'ajout depuis la bibliothèque déposait jusqu'ici tout au centre du
 * viewport : en enchaîner dix produisait une pile de dix images superposées,
 * qu'il fallait démêler à la main. On cherche donc en spirale autour du point
 * visé et l'on s'arrête au premier creux.
 *
 * `marge` évite les images qui se frôlent, visuellement pires que franchement
 * séparées.
 */
export function placerAuPremierCreux(
  occupees: Boite[],
  taille: { w: number; h: number },
  autour: { x: number; y: number },
  marge = 16,
): { x: number; y: number } {
  const chevauche = (x: number, y: number) =>
    occupees.some(
      (o) =>
        x < o.x + o.w + marge &&
        x + taille.w + marge > o.x &&
        y < o.y + o.h + marge &&
        y + taille.h + marge > o.y,
    );

  const depart = { x: autour.x - taille.w / 2, y: autour.y - taille.h / 2 };
  if (!chevauche(depart.x, depart.y)) return depart;

  // Spirale d'Archimède plutôt qu'une grille : elle privilégie la proximité au
  // point visé quelle que soit la direction, là où une grille remplirait
  // toujours vers la même diagonale et décentrerait la planche à la longue.
  const pas = Math.max(40, Math.min(taille.w, taille.h) / 2);
  const ANGLE_OR = 2.399963;
  for (let i = 1; i < 900; i++) {
    const r = pas * Math.sqrt(i) * 0.9;
    const a = i * ANGLE_OR;
    const x = depart.x + Math.cos(a) * r;
    const y = depart.y + Math.sin(a) * r;
    if (!chevauche(x, y)) return { x, y };
  }
  // Planche saturée : on rend le point visé plutôt que rien. Superposer reste
  // préférable à un ajout qui échoue en silence.
  return depart;
}

/**
 * Dispose plusieurs boîtes en grille propre (lignes alignées en haut, colonnes
 * de largeur commune), le bloc entier centré sur `autour`.
 *
 * `eviter` (boîtes déjà sur la planche) : si fourni, le BLOC est déplacé au
 * premier creux libre comme une seule boîte — la grille reste intacte, on ne
 * l'éparpille pas autour des images existantes. Sans `eviter` (dépôt au
 * curseur), on respecte l'endroit choisi par l'utilisateur.
 *
 * Renvoie les positions (coin haut-gauche) dans l'ordre des tailles reçues.
 */
export function disposerEnGrille(
  tailles: { w: number; h: number }[],
  autour: { x: number; y: number },
  eviter?: Boite[],
  ecart = 24,
): { x: number; y: number }[] {
  const n = tailles.length;
  if (n === 0) return [];
  // Plus large que haut : un écran est en paysage, et la lecture se fait en
  // lignes. 2 → 2×1, 4 → 2×2, 5-6 → 3×2, 7-9 → 3×3, 10-12 → 4×3…
  const cols = Math.min(n, Math.ceil(Math.sqrt(n * 1.33)));
  const rows = Math.ceil(n / cols);
  const largeurCol = Math.max(...tailles.map((t) => t.w));
  const hauteursLignes = Array.from({ length: rows }, (_, r) =>
    Math.max(...tailles.slice(r * cols, r * cols + cols).map((t) => t.h)),
  );
  const largeurBloc = cols * largeurCol + (cols - 1) * ecart;
  const hauteurBloc = hauteursLignes.reduce((s, h) => s + h, 0) + (rows - 1) * ecart;

  const coin = eviter
    ? placerAuPremierCreux(eviter, { w: largeurBloc, h: hauteurBloc }, autour)
    : { x: autour.x - largeurBloc / 2, y: autour.y - hauteurBloc / 2 };

  const positions: { x: number; y: number }[] = [];
  let y = coin.y;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (i >= n) break;
      // Chaque image centrée horizontalement dans sa colonne.
      const x = coin.x + c * (largeurCol + ecart) + (largeurCol - tailles[i].w) / 2;
      positions.push({ x, y });
    }
    y += hauteursLignes[r] + ecart;
  }
  return positions;
}
