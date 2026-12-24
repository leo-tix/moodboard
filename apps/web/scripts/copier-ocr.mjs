// Copie les fichiers de l'OCR embarqué dans public/ocr/<version>/, servis par
// notre propre domaine : l'app lit les cartels sans réseau et sans CDN tiers.
//
// Lancé par `dev` et `build`. Rien n'est commité (≈ 12 Mo, dérivés de
// node_modules) ; un téléphone n'en télécharge qu'une variante, ≈ 6,7 Mo.
//
//   worker.min.js                     worker de tesseract.js
//   tesseract-core-*-lstm.{js,wasm}   moteur : SIMD « relaxed », SIMD, sans SIMD
//   {fra,eng}.traineddata.gz          modèles « 4.0.0_best_int » : mêmes taux
//                                     d'erreur que « 4.0.0 », 3,6 Mo au lieu de 17
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const racine = join(dirname(fileURLToPath(import.meta.url)), "..");
const lire = (f) => readFileSync(join(racine, f), "utf8");
const echouer = (m) => { console.error(`[ocr] ${m}`); process.exit(1); };

// tesseract.js-core n'est pas une dépendance directe : sous pnpm, il ne se
// résout que depuis le dossier RÉEL de tesseract.js.
const paquet = (nom, depuis) => dirname(realpathSync(createRequire(depuis).resolve(`${nom}/package.json`)));
const tesseract = paquet("tesseract.js", join(racine, "package.json"));
const coeur = paquet("tesseract.js-core", join(tesseract, "package.json"));

const { version: installee } = JSON.parse(readFileSync(join(tesseract, "package.json"), "utf8"));
const versionDe = (f) => lire(f).match(/OCR_VERSION = ["']([\w.-]+)["']/)?.[1];
const version = versionDe("lib/capture/ocr.ts");
if (!version || version !== versionDe("public/sw.js")) {
  echouer("OCR_VERSION doit être identique dans lib/capture/ocr.ts et public/sw.js.");
}
if (!version.startsWith(`${installee}-`)) {
  echouer(`tesseract.js ${installee} est installé mais OCR_VERSION vaut « ${version} » : mettre « ${installee}-1 » dans lib/capture/ocr.ts et public/sw.js.`);
}

const fichiers = [
  [join(tesseract, "dist/worker.min.js"), "worker.min.js"],
  ...["relaxedsimd-lstm", "simd-lstm", "lstm"].flatMap((v) => ["js", "wasm"].map((e) => {
    const f = `tesseract-core-${v}.${e}`;
    return [join(coeur, f), f];
  })),
  ...["fra", "eng"].map((l) => [
    join(paquet(`@tesseract.js-data/${l}`, join(racine, "package.json")), "4.0.0_best_int", `${l}.traineddata.gz`),
    `${l}.traineddata.gz`,
  ]),
];

const base = join(racine, "public/ocr");
const cible = join(base, version);
mkdirSync(cible, { recursive: true });
for (const d of readdirSync(base)) if (d !== version) rmSync(join(base, d), { recursive: true, force: true });
let octets = 0, copies = 0;
for (const [source, nom] of fichiers) {
  if (!existsSync(source)) echouer(`fichier introuvable : ${source}`);
  const vers = join(cible, nom);
  const { size } = statSync(source);
  octets += size;
  if (existsSync(vers) && statSync(vers).size === size) continue;
  copyFileSync(source, vers);
  copies++;
}
console.log(`[ocr] ${version} : ${fichiers.length} fichiers, ${(octets / 1e6).toFixed(1)} Mo (${copies} copiés).`);
