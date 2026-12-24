"use client";

// Photos choisies dans la galerie : à quel moment de la visite appartiennent-
// elles, et lesquelles sont animées (à ne pas recadrer).

const memeJour = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Une photo dont l'heure de prise (EXIF) tombe le jour de la visite, ou
 *  aujourd'hui, prend SA place dans le carnet. Les autres suivent, dans l'ordre
 *  de la sélection. */
export async function instantsDePrise(photos: File[], visitDate?: string): Promise<number[]> {
  const maintenant = Date.now();
  const jours = [new Date(maintenant), ...(visitDate ? [new Date(visitDate)] : [])];
  let lire: ((f: File) => Promise<unknown>) | null = null;
  try {
    // Hors ligne, le module peut manquer : l'ordre de sélection suffit.
    const { default: exifr } = await import("exifr");
    lire = (f) => exifr.parse(f, ["DateTimeOriginal"]);
  } catch { /* voir ci-dessus */ }

  const instants: number[] = [];
  for (const [i, f] of photos.entries()) {
    let t = maintenant + i;
    try {
      const d = (await lire?.(f) as { DateTimeOriginal?: unknown } | undefined)?.DateTimeOriginal;
      if (d instanceof Date && d.getTime() <= maintenant && jours.some((j) => memeJour(j, d))) {
        // L'EXIF s'arrête à la seconde : départager une rafale par son rang.
        t = d.getTime() + (i % 1000);
      }
    } catch { /* pas d'EXIF lisible */ }
    instants.push(t);
  }
  return instants;
}

/** GIF, ou WebP / AVIF réellement animé. Un doute = non animé. */
export async function estAnimee(f: File): Promise<boolean> {
  if (f.type === "image/gif" || /\.gif$/i.test(f.name)) return true;
  if (!/^image\/(webp|avif)$/.test(f.type) && !/\.(webp|avif)$/i.test(f.name)) return false;
  try {
    const o = new Uint8Array(await f.slice(0, 64).arrayBuffer());
    const t = new TextDecoder("latin1").decode(o);
    if (t.startsWith("RIFF") && t.slice(8, 16) === "WEBPVP8X") return (o[20] & 0x02) !== 0;
    return t.slice(4, 8) === "ftyp" && t.slice(8, 40).includes("avis");
  } catch { return false; }
}
