// Redimensionnement/ré-encodage côté client avant upload — nécessaire pour
// la capture caméra native (`<input capture>`) : les photos brutes d'un
// téléphone récent dépassent couramment 10-20 Mo (au-delà de
// `QUOTA.MAX_FILE_SIZE_BYTES`, 10 Mo), ce qui faisait échouer l'upload sans
// message clair côté FAB de capture terrain. Passer par un `<canvas>` a un
// second effet utile : le résultat est toujours du JPEG standard, même si le
// navigateur avait rendu un format exotique (HEIC sur certains iPhone selon
// réglages) que `checkMimeType` côté serveur n'accepte pas.

const MAX_DIMENSION = 2400; // suffisant pour un DAM perso, pas pour l'impression
const JPEG_QUALITY = 0.86;

// Formats susceptibles de porter une animation. Un passage par `<canvas>` ne
// conserve QUE la première frame : ré-encoder un WebP animé (le format vers
// lequel les GIFs sont aujourd'hui convertis) le transformait en JPEG fixe.
// On les laisse donc intacts — le serveur les recompresse en WebP animé, en
// préservant l'animation (cf. `processAnimated` dans lib/image/process.ts).
const ANIMATABLE_TYPES = ["image/gif", "image/webp", "image/avif"];
const ANIMATABLE_EXTENSIONS = [".gif", ".webp", ".avif"];

function isAnimatable(file: File): boolean {
  const type = file.type.split(";")[0].trim().toLowerCase();
  if (ANIMATABLE_TYPES.includes(type)) return true;
  // `File.type` est vide quand l'OS ne connaît pas l'extension (cas courant
  // de .webp sous Windows) : on retombe sur le nom du fichier.
  if (type !== "") return false;
  const name = file.name.toLowerCase();
  return ANIMATABLE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

// WebP et AVIF sont le plus souvent des photos FIXES : les envoyer tels
// quels (comme les GIF) faisait buter une photo de 6-40 Mo sur la limite de
// corps de requête de Vercel (~4,5 Mo → 413) — retour de relecture. On lit
// donc l'en-tête du fichier pour ne préserver que les VRAIES animations.
async function isReallyAnimated(file: File): Promise<boolean> {
  const type = file.type.split(";")[0].trim().toLowerCase();
  const name = file.name.toLowerCase();
  if (type === "image/gif" || (type === "" && name.endsWith(".gif"))) return true;
  try {
    const head = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer());
    // latin1 : 1 octet = 1 caractère (pas de spread sur 64 Ko d'arguments).
    const dec = new TextDecoder("latin1");
    const ascii = (from: number, len: number) => dec.decode(head.subarray(from, from + len));
    // WebP : "RIFF....WEBP", puis chunk VP8X dont le bit 0x02 des drapeaux
    // signale une animation (et un chunk ANIM suit dans ce cas).
    if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
      if (ascii(12, 4) === "VP8X" && (head[20] & 0x02) !== 0) return true;
      return ascii(0, head.length).includes("ANIM");
    }
    // AVIF : boîte ftyp en tête ; la marque "avis" = séquence d'images.
    if (ascii(4, 4) === "ftyp") return ascii(8, 32).includes("avis");
  } catch {
    // Lecture impossible : prudence, on ne touche pas au fichier.
    return true;
  }
  return false;
}

export async function compressImageForUpload(file: File): Promise<File> {
  if (isAnimatable(file) && (await isReallyAnimated(file))) return file;

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY)
    );
    if (!blob) return file;

    // Le re-encodage grossit rarement le fichier, mais une photo déjà petite
    // et très compressée peut occasionnellement regonfler légèrement —
    // dans ce cas autant garder l'original.
    if (blob.size >= file.size) return file;

    const newName = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], newName, { type: "image/jpeg" });
  } catch {
    // `createImageBitmap` peut échouer sur un format non décodable par le
    // navigateur — l'upload tentera quand même avec le fichier original,
    // le serveur renverra un message d'erreur clair si le format est refusé.
    return file;
  }
}
