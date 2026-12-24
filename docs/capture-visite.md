# Capture de visite — architecture et contrat

Objectif : pendant une visite, on déclenche, et tout le reste est automatique —
recadrage de l'œuvre, lecture des cartels et panneaux, mise en ordre, envoi.
Avec ou sans réseau, sans jamais rien perdre, en voyant toujours l'état réel.

## Règles absolues
1. **Écrire d'abord.** Le blob est dans IndexedDB AVANT toute analyse ou envoi.
   Rien n'est effacé localement tant que le serveur n'a pas confirmé.
2. **L'original est conservé** (image recadrée comme texte lu) : toute décision
   automatique est réversible depuis le carnet.
3. **Idempotence** : l'identifiant serveur est dérivé de celui de la capture
   (`cap_<uuid>`). Rejouer un envoi ne crée jamais de doublon.
4. **L'ordre est celui de la prise** (`prisLe`), pas celui de l'arrivée.
5. **Dans le doute, ne pas toucher** : cadre incertain → photo entière ; texte
   illisible → la photo reste une photo.
6. **Aucun changement de schéma Prisma** : la prod n'a pas de migrations.

## Flux
déclencheur → `ajouterCapture` (IndexedDB) → `analyserCapture` (sur l'appareil,
hors ligne compris) → `POST /api/visits/[id]/captures` → tuile dans le carnet.

## Modules
| Module | Exporte |
|---|---|
| `lib/capture/types.ts` | types partagés |
| `lib/capture/geometrie.ts` | isomorphe, PUR : `redresserPixels(src: {data: Uint8Array\|Uint8ClampedArray, width, height, channels: 3\|4}, cadre, {maxDim}) → {data,width,height,channels}`, `dimensionsRedressees(cadre,w,h)`, `cadreValide(cadre)`, `CADRE_PLEIN` |
| `lib/capture/detection.ts` | PUR : `detecterCadrePixels({data(RGBA),width,height}) → {cadre: Cadre\|null, confiance}`, `scoreTextePixels(img) → 0..1` |
| `lib/capture/vision.ts` (client, Web Worker) | `detecterCadre(blob)`, `detecterCadreVideo(imageData)`, `redresser(blob, cadre, {maxDim}) → Promise<Blob>`, `scoreTexte(blob, cadre?)` |
| `lib/capture/ocr.ts` (client) | `lireTexte(blob, {cadre?}) → TexteExtrait \| null`, `preparerOcr()`, `ocrDisponible()` |
| `lib/capture/analyse.ts` (client) | `analyserCapture(blob, {mode, onEtape?}) → AnalyseCapture` (ne lève jamais : repli = œuvre, cadre null) |
| `lib/capture/file.ts` (client) | `ajouterCapture({cible, blob, mode, prisLe, titre?}) → id`, `ajouterNoteRapide({cible, html, prisLe})`, `useCapturesVisite(cible)` |
| `components/visits/capture/AppareilVisite.tsx` | appareil photo plein écran |
| `components/visits/capture/RecadrageModal.tsx` | recadrage a posteriori (4 coins) |

`cible = { visitId: string } | { localVisitId: string }`

`useCapturesVisite` → `CaptureVue[]` triées par `prisLe` :
`{ id, prisLe, apercuUrl: string|null, etat: "analyse"|"attente"|"envoi"|"envoyee"|"refusee", nature?: NatureCapture|"note", texteHtml?, erreur? }`.
Une capture « envoyee » reste listée jusqu'à ce que sa tuile serveur soit visible.

## API
`POST /api/visits/[id]/captures` (multipart) — `captureId` (uuid), `prisLe` (ms),
`nature` (`oeuvre|texte|note`), `file` (original ≤ 2400 px ; absent pour `note`),
`cadre` (JSON `Cadre`, absent = pas de recadrage), `titre`, `html`, `genre`,
`champs` (JSON), `placer` (`0` = ne pas insérer dans la disposition ; défaut 1).
→ `{ type: "image"|"note", id: "cap_<uuid>", tile: BentoTile }`. Idempotent (200 si déjà là).
Le recadrage est fait PAR LE SERVEUR depuis l'original (`redresserPixels`).
Un cartel lu enrichit (titre/auteur/année) la photo d'œuvre qui le précède
immédiatement (≤ 3 min) si elle porte encore son titre par défaut.

`POST /api/visits/[id]/captures/[captureId]/convertir` `{ vers: "image"|"note", html?, cadre? }`
→ même réponse ; remplace la tuile en place.

`GET /api/inspirations/[id]/recadrer` → `{ originalKey, width, height, cadre }` ;
`POST` `{ cadre: Cadre|null }` → `{ storageKey, thumbnailKey, width, height }`.
Mémorisé dans `Image.exifData.recadrage = { originalKey, cadre, originalSize }` ;
le poids de l'original est compté dans `thumbnailSize` (quota exact).

`POST /api/visits/[id]/audio` accepte aussi `captureId` et `prisLe`.

## Ordre
`JournalTile.prisLe?: number`. Insertion : AVANT la première tuile dont `prisLe`
est postérieur, sinon à la fin. Sous verrou de ligne. Le `PATCH layout` réinsère
les tuiles à `prisLe` que le client ne connaissait pas encore.

**Séparateurs.** Leur texte ne vit que dans la disposition : les perdre est
définitif. `PATCH layout` accepte `separateursConnus?: string[]` (≤ 1000), les
identifiants de séparateurs que ce client a VUS côté serveur. Un séparateur en
base, absent de l'envoi ET de cette liste, a été ajouté ailleurs : il est
conservé devant la tuile qu'il introduisait (à défaut après la précédente).
Présent dans la liste mais absent de l'envoi = supprimé par l'utilisateur. Sans
le champ (anciens clients), toute absence vaut suppression. La réponse porte la
disposition effective.

## Garde-fous image
120 Mpx au plus à l'entrée, vérifiés sur l'en-tête (4xx au-delà) ; 24 Mpx au
plus dépliés en mémoire pour un redressement. `convertir` en texte est refusé
(410) si la photo d'origine n'existe plus, réessayable (5xx) si le stockage est
en panne : la photo n'est jamais supprimée sans sa copie.
