"use client";

import { useEffect, useRef } from "react";
import type { CloudImage } from "@/app/api/library/cloud/route";
import { calculerDisposition, type CloudLabel, type CloudMode } from "@/lib/moodboard/cloudLayout";
import {
  ATLAS, LARGEUR_VIGNETTE, choisirCell, chargerManquantes, decoder, obtenirAtlas, urlCors, urlOriginal,
  type Decodee,
} from "@/lib/moodboard/cloudAtlas";
import {
  amortissement, avancer, distanceCadrage, distanceFocus, easeInOutCubic, formatQuad, interpolerOrbite,
  libellesVisibles, opaciteFocus, projeter, pxParUnite, rayonsFocus, recadrageSource, tourner, deplacer,
  zoomerVers, type Orbite, type PointEcran, type RectLibelle,
} from "@/lib/moodboard/cloud3d/math";
import {
  FS_ETOILES, FS_FOND, VS_ETOILES, VS_FOND, fragmentVignette, vertexVignette,
} from "@/lib/moodboard/cloud3d/shaders";
import { getImageUrl, getThumbnailUrl } from "@/lib/storage/urls";

interface Props {
  images: CloudImage[];
  mode: CloudMode;
  /** Images déjà posées sur la planche — assombries, mais toujours cliquables. */
  dejaPosees: Set<string>;
  /** Images cochées pour une insertion groupée — entourées d'un contour. */
  selection: Set<string>;
  /** Clic sur une vignette. `multi` = Maj, Ctrl ou Cmd enfoncé. */
  onPick: (image: CloudImage, ecranX: number, ecranY: number, opts: { multi: boolean }) => void;
  onProgres?: (charges: number, total: number) => void;
}

interface Api {
  mode: (m: CloudMode) => void;
  deja: () => void;
  sel: () => void;
  recentrer: () => void;
}

const FOV = 50;
const TRANSITION_S = 2.0;      // changement de mode (A8)
const VOL_FOCUS_S = 0.6;       // vol vers une image (A9)
const APPUI_LONG_MS = 450;     // appui long = focus (A9)
const SEUIL_GESTE_PX = 6;      // au-delà, ce n'est plus un clic (A3)
const SEUIL_DETAIL_PX = 200;   // au-delà, texture dédiée (A7)
const MAX_DETAILS = 16;        // cache LRU des textures dédiées
const BUDGET_DETAILS = 160 * 1024 * 1024;
const BUDGET_PEINTURE_MS = 6;  // peinture d'atlas par frame (A8)
const FLOU_MAX = 1.6;          // biais de mip au plus flou (A11)

/** Couleur RÉELLEMENT visible derrière l'élément : fonds translucides composés. */
function couleurEffective(el: HTMLElement): [number, number, number] {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1;
  const ctx = cv.getContext("2d", { willReadFrequently: true })!;
  const lire = (css: string): [number, number, number, number] => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;   // le canvas comprend toute syntaxe CSS (oklch, color-mix…)
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const couches: [number, number, number, number][] = [];
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const bg = getComputedStyle(n).backgroundColor;
    if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") continue;
    const c = lire(bg);
    if (c[3] <= 0) continue;
    couches.push(c);
    if (c[3] >= 1) break;
  }
  let rgb: [number, number, number] = [255, 255, 255];
  for (let i = couches.length - 1; i >= 0; i--) {
    const [r, g, b, a] = couches[i];
    rgb = [r * a + rgb[0] * (1 - a), g * a + rgb[1] * (1 - a), b * a + rgb[2] * (1 - a)];
  }
  return [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])];
}

/** Pseudo-aléa déterministe : le champ d'étoiles est le même à chaque ouverture. */
function alea(graine: number) {
  let s = graine >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function ImageCloudScene({ images, mode, dejaPosees, selection, onPick, onProgres }: Props) {
  const racine = useRef<HTMLDivElement>(null);
  const hote = useRef<HTMLDivElement>(null);
  const couche = useRef<HTMLDivElement>(null);   // libellés, en DOM impératif
  const bulle = useRef<HTMLDivElement>(null);    // titre au survol
  const anime = useRef<HTMLImageElement>(null);  // lecture du GIF survolé
  const api = useRef<Api | null>(null);

  const onPickRef = useRef(onPick);
  const onProgresRef = useRef(onProgres);
  const modeRef = useRef(mode);
  const dejaRef = useRef(dejaPosees);
  const selRef = useRef(selection);
  useEffect(() => { onPickRef.current = onPick; }, [onPick]);
  useEffect(() => { onProgresRef.current = onProgres; }, [onProgres]);

  useEffect(() => {
    if (!hote.current || images.length === 0) return;
    const el = hote.current;
    const abort = new AbortController();
    let nettoyer: (() => void) | null = null;

    (async () => {
      // `three` n'est chargé QUE lorsque le nuage s'ouvre.
      const THREE = await import("three");
      if (abort.signal.aborted) return;
      type Tex = InstanceType<typeof THREE.Texture>;
      type Mat = InstanceType<typeof THREE.ShaderMaterial>;
      type Geo = InstanceType<typeof THREE.InstancedBufferGeometry>;
      type Attr = InstanceType<typeof THREE.InstancedBufferAttribute>;
      type Maillage = InstanceType<typeof THREE.Mesh>;

      const tactile = matchMedia("(pointer: coarse)").matches;
      const scene = new THREE.Scene();
      // Le CONTENU reste fixe, c'est la caméra qui orbite autour du point
      // regardé. Le groupe est gardé : libellés et désignation passent par sa
      // matrice, si bien qu'une rotation du monde resterait cohérente (A4).
      const monde = new THREE.Group();
      scene.add(monde);
      const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 5000);

      const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: "high-performance" });
      // Ratio de pixels plafonné (Codrops) : à 2, 1,8× plus de pixels pour
      // un gain invisible.
      renderer.setPixelRatio(Math.min(devicePixelRatio || 1, tactile ? 1.5 : 1.75));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      el.appendChild(renderer.domElement);
      renderer.domElement.style.display = "block";
      const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      const maxTex = renderer.capabilities.maxTextureSize;

      // ── Couleurs (A1, A13) ──────────────────────────────────────────────
      const fond8 = couleurEffective(el);
      const lum = (0.2126 * fond8[0] + 0.7152 * fond8[1] + 0.0722 * fond8[2]) / 255;
      const sombre = lum < 0.5;
      const srgb = (r: number, g: number, b: number) => new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
      const melange = (a: number[], b: number[], t: number) => srgb(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
      const uFond = { value: srgb(fond8[0], fond8[1], fond8[2]) };
      renderer.setClearColor(uFond.value, 1);

      // ── Disposition ─────────────────────────────────────────────────────
      const n = images.length;
      const cell = choisirCell(n, tactile);
      const atlas = obtenirAtlas(images.map((i) => i.k), cell);
      const nbAtlas = atlas.canvases.length;

      const aPosA = new Float32Array(n * 3);
      const aPosB = new Float32Array(n * 3);
      const aUvRect = new Float32Array(n * 4);
      const aFormat = new Float32Array(n * 2);
      const aDim = new Float32Array(n);
      const aSel = new Float32Array(n);
      const aIdx = new Float32Array(n);
      const aT0 = new Float32Array(n).fill(-1);   // -1 = pas encore peinte
      const aCache = new Float32Array(n);         // 1 = remplacée par une texture dédiée
      const ratioApi = images.map((im) => (im.w && im.h ? im.w / im.h : null));
      const ratioDe = (i: number) => atlas.cases[i].ratio ?? ratioApi[i] ?? 1;
      const majFormat = (i: number) => {
        const [fx, fy] = formatQuad(ratioDe(i));
        aFormat[i * 2] = fx; aFormat[i * 2 + 1] = fy;
        const uv = atlas.cases[i].uv;
        aUvRect.set(uv, i * 4);
      };
      for (let i = 0; i < n; i++) {
        aIdx[i] = i;
        majFormat(i);
        // Déjà peinte lors d'une ouverture précédente : visible tout de suite.
        if (atlas.cases[i].etat === 1) aT0[i] = 0;
      }
      const dejaPeintes = atlas.cases.some((c) => c.etat === 1);

      const uTemps = { value: 0 };
      const uT = { value: 1 };
      const uHover = { value: -1 };
      const uTaille = { value: 7 };
      const uCible = { value: new THREE.Vector3() };
      const uR0 = { value: 50 };
      const uR1 = { value: 200 };
      const uDistFocus = { value: 200 };
      const uFlouMax = { value: FLOU_MAX };
      const uPxMonde = { value: 0.001 };
      const uCouleurSel = { value: srgb(76, 141, 255) };
      const uCouleurSurvol = { value: sombre ? srgb(255, 255, 255) : srgb(20, 20, 20) };
      const communs = { uHover, uTaille, uT, uTemps, uCible, uR0, uR1, uDistFocus, uFlouMax, uPxMonde, uCouleurSel, uCouleurSurvol };

      let transition = 1;
      let centre = new THREE.Vector3();
      let rayon = 60;

      const mesurerNuage = () => {
        centre = new THREE.Vector3();
        for (let i = 0; i < n; i++) { centre.x += aPosB[i * 3]; centre.y += aPosB[i * 3 + 1]; centre.z += aPosB[i * 3 + 2]; }
        centre.multiplyScalar(1 / Math.max(1, n));
        let r = 1;
        for (let i = 0; i < n; i++) {
          const dx = aPosB[i * 3] - centre.x, dy = aPosB[i * 3 + 1] - centre.y, dz = aPosB[i * 3 + 2] - centre.z;
          r = Math.max(r, Math.sqrt(dx * dx + dy * dy + dz * dz));
        }
        rayon = r + uTaille.value;
      };
      let rayonEtoiles = 0;

      // ── Textures d'atlas ────────────────────────────────────────────────
      const configurer = (t: Tex, mips: boolean) => {
        t.generateMipmaps = mips;
        t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.anisotropy = mips ? aniso : 1;
      };
      const textures = atlas.canvases.map((cv, a) => {
        const t = new THREE.CanvasTexture(cv);
        t.colorSpace = THREE.SRGBColorSpace;
        configurer(t, atlas.restants[a] === 0);
        return t;
      });
      const texPrete = new Array<boolean>(nbAtlas).fill(false);   // premier téléversement fait ?
      const texMips = atlas.restants.map((r) => r === 0);           // mipmaps générées ?
      const aInitialiser = Array.from({ length: nbAtlas }, (_, a) => a);
      const aMipmapper: number[] = [];
      const sourceCase = new THREE.Texture();                        // jamais téléversée : simple porteur

      // ── Maillages : 2 passes par atlas (opaque puis estompée) ────────────
      const geos: Geo[] = [];
      const maillages: Maillage[][] = [];
      const materiaux: Mat[] = [];
      const attrs: Record<string, Attr>[] = [];
      for (let a = 0; a < nbAtlas; a++) {
        const debut = a * atlas.parAtlas, fin = Math.min(n, debut + atlas.parAtlas);
        const base = new THREE.PlaneGeometry(1, 1);
        const geo = new THREE.InstancedBufferGeometry();
        geo.setIndex(base.index);
        geo.setAttribute("position", base.attributes.position);
        geo.instanceCount = fin - debut;
        // VUES sur les tableaux globaux : une écriture globale suffit, il ne
        // reste qu'à marquer l'attribut.
        const vue = (src: Float32Array, taille: number) =>
          new THREE.InstancedBufferAttribute(src.subarray(debut * taille, fin * taille), taille);
        const at: Record<string, Attr> = {
          aPosA: vue(aPosA, 3), aPosB: vue(aPosB, 3), aUvRect: vue(aUvRect, 4), aFormat: vue(aFormat, 2),
          aDim: vue(aDim, 1), aSel: vue(aSel, 1), aIdx: vue(aIdx, 1), aT0: vue(aT0, 1), aCache: vue(aCache, 1),
        };
        for (const [k, v] of Object.entries(at)) geo.setAttribute(k, v);
        attrs.push(at);
        geos.push(geo);
        const uniforms = { ...communs, uTex: { value: textures[a] }, uTexel: { value: new THREE.Vector2(0.5 / ATLAS, 0.5 / ATLAS) } };
        const paire: Maillage[] = [];
        for (const passe of [0, 1] as const) {
          const mat = new THREE.ShaderMaterial({
            vertexShader: vertexVignette(false), fragmentShader: fragmentVignette(passe), uniforms,
            transparent: passe === 1, depthWrite: passe === 0,
          });
          materiaux.push(mat);
          const m = new THREE.Mesh(geo, mat);
          m.frustumCulled = false;   // les quads sont placés dans le shader
          m.renderOrder = passe === 0 ? 0 : 2;
          m.visible = false;         // jusqu'au premier téléversement de l'atlas
          monde.add(m);
          paire.push(m);
        }
        maillages.push(paire);
      }
      const marquer = (nom: string, a?: number) => {
        for (let k = 0; k < nbAtlas; k++) if (a === undefined || a === k) attrs[k][nom].needsUpdate = true;
      };

      // ── Fond HDRI et étoiles (A13) ──────────────────────────────────────
      const blanc = [255, 255, 255], noir = [0, 0, 0];
      const uniFond = {
        uInvProj: { value: new THREE.Matrix4() },
        uCamMonde: { value: new THREE.Matrix4() },
        uFond,
        uZenith: { value: melange(fond8, sombre ? blanc : noir, sombre ? 0.07 : 0.035) },
        uNadir: { value: melange(fond8, noir, sombre ? 0.45 : 0.06) },
        uLueur: { value: melange(fond8, sombre ? [120, 140, 190] : [190, 205, 240], sombre ? 0.16 : 0.3) },
        uDirLueur: { value: new THREE.Vector3(0.55, 0.35, -0.75).normalize() },
      };
      const geoFond = new THREE.BufferGeometry();
      geoFond.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
      const matFond = new THREE.ShaderMaterial({ vertexShader: VS_FOND, fragmentShader: FS_FOND, uniforms: uniFond, depthTest: false, depthWrite: false });
      const fondMesh = new THREE.Mesh(geoFond, matFond);
      fondMesh.frustumCulled = false;
      fondMesh.renderOrder = -10;
      scene.add(fondMesh);

      // Première disposition (nécessaire pour dimensionner les étoiles).
      // `imp` : importance du libellé (effectif du groupe) ramenée à 0..1 par
      // rapport au plus gros groupe du mode — sert à départager les
      // chevauchements et à graduer la taille du texte.
      let etiquettes: { l: CloudLabel; s: HTMLSpanElement; w: number; h: number; sortante: boolean; imp: number }[] = [];
      const premiere = calculerDisposition(images, modeRef.current);
      for (let i = 0; i < n; i++) {
        const p = premiere.points[i];
        aPosA[i * 3] = aPosB[i * 3] = p.x;
        aPosA[i * 3 + 1] = aPosB[i * 3 + 1] = p.y;
        aPosA[i * 3 + 2] = aPosB[i * 3 + 2] = p.z;
      }
      mesurerNuage();

      rayonEtoiles = rayon;   // les étoiles restent fixes d'un mode à l'autre
      const NB_ETOILES = 1100;
      const hasard = alea(20260806);
      const posE = new Float32Array(NB_ETOILES * 3);
      const tailleE = new Float32Array(NB_ETOILES);
      for (let i = 0; i < NB_ETOILES; i++) {
        // Coquille entre 1,8 et 7 rayons : assez loin pour ne jamais gêner,
        // assez près pour une vraie parallaxe quand on tourne.
        const u = hasard() * 2 - 1, th = hasard() * Math.PI * 2, r = rayon * (1.8 + 5.2 * Math.pow(hasard(), 0.7));
        const s = Math.sqrt(1 - u * u);
        posE[i * 3] = centre.x + r * s * Math.cos(th);
        posE[i * 3 + 1] = centre.y + r * u;
        posE[i * 3 + 2] = centre.z + r * s * Math.sin(th);
        tailleE[i] = 1 + hasard() * 1.6;
      }
      const geoE = new THREE.BufferGeometry();
      geoE.setAttribute("position", new THREE.BufferAttribute(posE, 3));
      geoE.setAttribute("aTaille", new THREE.BufferAttribute(tailleE, 1));
      const matE = new THREE.ShaderMaterial({
        vertexShader: VS_ETOILES, fragmentShader: FS_ETOILES, transparent: true, depthWrite: false,
        uniforms: {
          uCouleur: { value: sombre ? srgb(230, 236, 255) : srgb(40, 44, 60) },
          uOpacite: { value: sombre ? 0.38 : 0.28 },
          uPixelRatio: { value: renderer.getPixelRatio() },
          uEch: { value: rayon },
        },
      });
      const etoiles = new THREE.Points(geoE, matE);
      etoiles.renderOrder = 1;   // après les opaques, avant les images estompées
      etoiles.frustumCulled = false;
      scene.add(etoiles);

      // ── Libellés (A4) ───────────────────────────────────────────────────
      const creerLibelles = (labels: CloudLabel[]) => {
        const c = couche.current;
        if (!c) return;
        for (const e of etiquettes) e.sortante = true;
        const importance = (l: CloudLabel) => (l as CloudLabel & { importance?: number }).importance;
        const maxImp = Math.max(0, ...labels.map((l) => importance(l) ?? 0));
        for (const l of labels) {
          const s = document.createElement("span");
          s.textContent = l.texte;
          const brut = importance(l);
          const imp = brut === undefined || maxImp <= 0 ? 0.5 : Math.sqrt(Math.max(0, brut) / maxImp);
          s.className = "pointer-events-none absolute top-0 left-0 uppercase tracking-wide text-[var(--text-secondary)] whitespace-nowrap will-change-transform";
          s.style.fontSize = `${10 + Math.round(imp * 4)}px`;
          s.style.opacity = "0";
          c.appendChild(s);
          etiquettes.push({ l, s, w: 0, h: 0, sortante: false, imp });
        }
        // Une seule lecture de mise en page pour tout le lot.
        for (const e of etiquettes) if (!e.w) { e.w = e.s.offsetWidth; e.h = e.s.offsetHeight; }
      };
      creerLibelles(premiere.labels);

      // ── Caméra en orbite (A2) ───────────────────────────────────────────
      let largeur = 1, hauteur = 1;
      const vueDepart = (): Orbite => ({
        cx: centre.x, cy: centre.y, cz: centre.z,
        d: distanceCadrage(rayon, FOV, largeur / hauteur), theta: 0.22, phi: Math.PI / 2 - 0.16,
      });
      let orbite: Orbite = { cx: 0, cy: 0, cz: 0, d: 200, theta: 0, phi: Math.PI / 2 };
      const dMin = () => Math.max(1.2, uTaille.value * 0.25);
      const dMax = () => distanceCadrage(rayon, FOV, largeur / hauteur) * 2.6;
      let vol: { de: Orbite; vers: Orbite; t: number; duree: number } | null = null;
      const voler = (vers: Orbite, duree: number) => { vol = { de: { ...orbite }, vers, t: 0, duree }; reveiller(); };
      // Inertie : vitesses en unités PAR SECONDE, amorties selon dt.
      const inertie = { theta: 0, phi: 0, px: 0, py: 0 };
      let zoomAttente = 0, zoomNx = 0, zoomNy = 0;

      const appliquerCamera = () => {
        const [ex, ey, ez] = [
          orbite.cx + orbite.d * Math.sin(orbite.phi) * Math.sin(orbite.theta),
          orbite.cy + orbite.d * Math.cos(orbite.phi),
          orbite.cz + orbite.d * Math.sin(orbite.phi) * Math.cos(orbite.theta),
        ];
        camera.position.set(ex, ey, ez);
        camera.up.set(0, 1, 0);
        camera.lookAt(orbite.cx, orbite.cy, orbite.cz);
        const near = Math.max(0.05, Math.min(5, orbite.d * 0.02));
        const far = orbite.d + Math.max(rayon, rayonEtoiles) * 12;
        if (Math.abs(camera.near - near) > 1e-3 || Math.abs(camera.far - far) > 1) {
          camera.near = near; camera.far = far; camera.updateProjectionMatrix();
        }
        camera.updateMatrixWorld();
        monde.updateMatrixWorld();
        uCible.value.set(orbite.cx, orbite.cy, orbite.cz);
        const [r0, r1] = rayonsFocus(orbite.d, rayon);
        uR0.value = r0; uR1.value = r1;
        uDistFocus.value = orbite.d;
        uniFond.uInvProj.value.copy(camera.projectionMatrixInverse);
        uniFond.uCamMonde.value.copy(camera.matrixWorld);
      };

      const redim = () => {
        largeur = Math.max(1, el.clientWidth); hauteur = Math.max(1, el.clientHeight);
        renderer.setSize(largeur, hauteur, false);
        renderer.domElement.style.width = "100%";
        renderer.domElement.style.height = "100%";
        camera.aspect = largeur / hauteur;
        camera.updateProjectionMatrix();
        uPxMonde.value = (2 * Math.tan((FOV * Math.PI) / 360)) / hauteur;
        reveiller();
      };

      // ── Boucle qui s'endort (A8) ────────────────────────────────────────
      let rafId = 0;
      let sale = true;
      let dernierInstant = 0;
      const debut = performance.now();
      // Images du cache : leur fondu d'apparition doit aller à son terme.
      let dernierNe = dejaPeintes ? 0 : -10;
      const reveiller = () => {
        sale = true;
        if (!rafId && !abort.signal.aborted) rafId = requestAnimationFrame(frame);
      };

      // ── Chargement progressif ───────────────────────────────────────────
      const prets: { i: number; d: Decodee | null }[] = [];
      let charges = atlas.cases.filter((c) => c.etat !== 0).length;
      onProgresRef.current?.(charges, n);
      void chargerManquantes(atlas, images.map((i) => i.k), (i, d) => { prets.push({ i, d }); reveiller(); }, abort.signal);

      const peindreLot = () => {
        if (!prets.length) return false;
        const t0 = performance.now();
        const touches = new Set<number>();
        while (prets.length && performance.now() - t0 < BUDGET_PEINTURE_MS) {
          const { i, d } = prets.shift()!;
          const c = atlas.cases[i];
          if (!d) { atlas.echouer(i); }
          else {
            const caseCv = atlas.peindre(i, d.src, d.w, d.h, ratioApi[i]);
            d.src.close?.();
            // Téléversement PARTIEL : seule la case change sur le GPU.
            if (texPrete[c.atlas] && !texMips[c.atlas]) {
              sourceCase.image = caseCv;
              renderer.copyTextureToTexture(sourceCase, textures[c.atlas], null,
                new THREE.Vector2(c.col * cell, ATLAS - (c.row + 1) * cell));
            }
            majFormat(i);
            aT0[i] = uTemps.value;
            dernierNe = uTemps.value;
            touches.add(c.atlas);
          }
          charges++;
          if (atlas.restants[c.atlas] === 0 && !texMips[c.atlas]) aMipmapper.push(c.atlas);
        }
        for (const a of touches) { marquer("aFormat", a); marquer("aUvRect", a); marquer("aT0", a); }
        onProgresRef.current?.(charges, n);
        return true;
      };

      // ── Textures dédiées de gros plan (A7) ──────────────────────────────
      interface Detail { cle: string; i: number; niveau: "v" | "o"; tex: Tex | null; octets: number; vu: number; rect: [number, number, number, number]; texel: [number, number]; echec?: boolean }
      const details = new Map<string, Detail>();
      let chargementsDetail = 0;
      const slots = Array.from({ length: MAX_DETAILS }, () => {
        const u = {
          aPosA: { value: new THREE.Vector3() }, aPosB: { value: new THREE.Vector3() },
          aUvRect: { value: new THREE.Vector4() }, aFormat: { value: new THREE.Vector2(1, 1) },
          aDim: { value: 0 }, aSel: { value: 0 }, aIdx: { value: -1 }, aT0: { value: 0 }, aCache: { value: 0 },
          uTex: { value: null as Tex | null }, uTexel: { value: new THREE.Vector2() },
        };
        const uniforms = { ...communs, ...u };
        const ms = ([0, 1] as const).map((passe) => {
          const mat = new THREE.ShaderMaterial({
            vertexShader: vertexVignette(true), fragmentShader: fragmentVignette(passe), uniforms,
            transparent: passe === 1, depthWrite: passe === 0,
          });
          materiaux.push(mat);
          const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
          m.frustumCulled = false;
          m.renderOrder = passe === 0 ? 0 : 2;
          m.visible = false;
          monde.add(m);
          return m;
        });
        return { u, ms, i: -1 };
      });

      const chargerDetail = (det: Detail, besoinPx: number) => {
        chargementsDetail++;
        const im = images[det.i];
        const url = det.niveau === "v" ? urlCors(getThumbnailUrl(im.k)) : urlOriginal(im.s);
        const cap = Math.min(2048, maxTex, Math.max(256, Math.ceil(besoinPx * 1.3)));
        void decoder(url, abort.signal, (w, h) => {
          const k = Math.min(1, cap / Math.max(w, h));
          return k < 1 ? { w: Math.round(w * k), h: Math.round(h * k) } : null;
        }).then((d) => {
          chargementsDetail--;
          if (abort.signal.aborted) { d?.src.close?.(); return; }
          if (!d) { det.echec = true; return; }
          const t = new THREE.Texture(d.src as TexImageSource as never);
          t.flipY = false;   // ImageBitmap : le retournement est ignoré par le navigateur
          t.colorSpace = THREE.SRGBColorSpace;
          configurer(t, true);
          t.needsUpdate = true;
          t.onUpdate = () => { d.src.close?.(); };
          const crop = recadrageSource(d.w, d.h);
          // Pas de retournement : v = 0 est le HAUT de l'image, d'où dv < 0.
          det.rect = [crop.sx / d.w, (crop.sy + crop.sh) / d.h, crop.sw / d.w, -crop.sh / d.h];
          det.texel = [0.5 / d.w, 0.5 / d.h];
          det.tex = t;
          det.octets = d.w * d.h * 4 * 1.34;
          reveiller();
        });
      };

      const p = { x: 0, y: 0, z: 0 } as PointEcran;
      const tailleK = (i: number) => {
        const ne = aT0[i] < 0 ? 0 : Math.min(1, Math.max(0, (uTemps.value - aT0[i]) / 0.45));
        return uTaille.value * (i === survolIdx ? 1.4 : 1) * (0.85 + 0.15 * ne);
      };
      const positionCourante = (i: number, out: number[]) => {
        const t = uT.value;
        out[0] = aPosA[i * 3] + (aPosB[i * 3] - aPosA[i * 3]) * t;
        out[1] = aPosA[i * 3 + 1] + (aPosB[i * 3 + 1] - aPosA[i * 3 + 1]) * t;
        out[2] = aPosA[i * 3 + 2] + (aPosB[i * 3 + 2] - aPosA[i * 3 + 2]) * t;
        return out;
      };
      const tmp = [0, 0, 0];

      const majDetails = () => {
        const dpr = renderer.getPixelRatio();
        const mw = monde.matrixWorld.elements, vw = camera.matrixWorldInverse.elements;
        const candidats: { i: number; w: number; h: number; m: number }[] = [];
        for (let i = 0; i < n; i++) {
          if (aT0[i] < 0) continue;
          positionCourante(i, tmp);
          if (!projeter(tmp[0], tmp[1], tmp[2], mw, vw, largeur, hauteur, FOV, p)) continue;
          const ppu = pxParUnite(hauteur, FOV, p.z) * dpr * tailleK(i);
          const w = ppu * aFormat[i * 2], h = ppu * aFormat[i * 2 + 1];
          const m = Math.max(w, h);
          if (m <= SEUIL_DETAIL_PX) continue;
          // Hors écran : inutile de charger.
          if (p.x * dpr + w / 2 < 0 || p.x * dpr - w / 2 > largeur * dpr || p.y * dpr + h / 2 < 0 || p.y * dpr - h / 2 > hauteur * dpr) continue;
          candidats.push({ i, w, h, m });
        }
        candidats.sort((a, b) => b.m - a.m);
        const retenus = candidats.slice(0, MAX_DETAILS);
        const maintenant = performance.now();
        const affiches = new Map<number, Detail>();
        for (const c of retenus) {
          const im = images[c.i];
          const r = ratioDe(c.i);
          const tw = Math.min(LARGEUR_VIGNETTE, im.w ?? LARGEUR_VIGNETTE), th = tw / r;
          const niveau: "v" | "o" = tw >= c.w && th >= c.h ? "v" : "o";
          const cle = `${c.i}:${niveau}`;
          let det = details.get(cle);
          if (!det) {
            det = { cle, i: c.i, niveau, tex: null, octets: 0, vu: maintenant, rect: [0, 0, 1, 1], texel: [0, 0] };
            details.set(cle, det);
          }
          det.vu = maintenant;
          if (!det.tex && !det.echec && chargementsDetail < 4 && !details.get(cle + ":charge")) {
            details.set(cle + ":charge", det);   // marqueur « en cours »
            chargerDetail(det, c.m);
          }
          // Le meilleur niveau DISPONIBLE : la vignette en attendant l'original.
          const prete = det.tex ? det : details.get(`${c.i}:v`)?.tex ? details.get(`${c.i}:v`)! : null;
          if (prete) { prete.vu = maintenant; affiches.set(c.i, prete); }
        }
        // Attribution des emplacements, et masquage des instances d'atlas
        // correspondantes (sinon une image estompée se mélangerait deux fois).
        let change = false;
        const libres = slots.filter((s) => !affiches.has(s.i));
        for (const s of libres) {
          if (s.i >= 0) { aCache[s.i] = 0; change = true; }
          s.i = -1; s.ms.forEach((m) => (m.visible = false));
        }
        for (const [i, det] of affiches) {
          let s = slots.find((x) => x.i === i);
          if (!s) { s = slots.find((x) => x.i < 0)!; s.i = i; aCache[i] = 1; change = true; }
          s.u.uTex.value = det.tex;
          s.u.aUvRect.value.set(...det.rect);
          s.u.uTexel.value.set(...det.texel);
          s.ms.forEach((m) => (m.visible = true));
        }
        if (change) marquer("aCache");
        // LRU : au plus 16 textures et ~160 Mo, jamais celles affichées.
        const enCours = new Set(affiches.values());
        const entrees = [...new Set(details.values())].filter((d) => d.tex).sort((a, b) => a.vu - b.vu);
        let total = entrees.reduce((s, d) => s + d.octets, 0);
        let reste = entrees.length;
        for (const d of entrees) {
          if (reste <= MAX_DETAILS && total <= BUDGET_DETAILS) break;
          if (enCours.has(d)) continue;
          d.tex!.dispose();
          total -= d.octets; reste--;
          details.delete(d.cle); details.delete(d.cle + ":charge");
        }
      };
      const majSlots = () => {
        // Les uniformes « instance » suivent les tableaux globaux à chaque frame.
        for (const s of slots) {
          if (s.i < 0) continue;
          const i = s.i;
          s.u.aPosA.value.set(aPosA[i * 3], aPosA[i * 3 + 1], aPosA[i * 3 + 2]);
          s.u.aPosB.value.set(aPosB[i * 3], aPosB[i * 3 + 1], aPosB[i * 3 + 2]);
          s.u.aFormat.value.set(aFormat[i * 2], aFormat[i * 2 + 1]);
          s.u.aDim.value = aDim[i]; s.u.aSel.value = aSel[i]; s.u.aIdx.value = i; s.u.aT0.value = aT0[i];
        }
      };

      // ── Désignation (A3) ────────────────────────────────────────────────
      // Projection manuelle, identique au shader (position interpolée, taille
      // affichée y compris le grossissement au survol et l'apparition, contour
      // compris). Faite AU POINTERDOWN, avec les coordonnées de l'évènement.
      let survolIdx = -1;
      const designer = (mx: number, my: number): number => {
        const mw = monde.matrixWorld.elements, vw = camera.matrixWorldInverse.elements;
        let meilleur = -1, plusProche = Infinity;
        for (let i = 0; i < n; i++) {
          if (aT0[i] < 0) continue;
          positionCourante(i, tmp);
          if (!projeter(tmp[0], tmp[1], tmp[2], mw, vw, largeur, hauteur, FOV, p)) continue;
          if (p.z >= plusProche) continue;
          const ppu = pxParUnite(hauteur, FOV, p.z) * tailleK(i);
          const bord = aSel[i] ? 3.5 : i === survolIdx ? 1.5 : 0;
          const dx = ppu * aFormat[i * 2] / 2 + bord, dy = ppu * aFormat[i * 2 + 1] / 2 + bord;
          if (Math.abs(mx - p.x) <= dx && Math.abs(my - p.y) <= dy) { plusProche = p.z; meilleur = i; }
        }
        return meilleur;
      };

      const majSurvol = (i: number) => {
        if (i === survolIdx) return;
        survolIdx = i;
        uHover.value = i;
        const b = bulle.current;
        if (b) {
          if (i >= 0) {
            const img = images[i];
            b.textContent = (img.t || "Sans titre") + (img.g.length ? ` · ${img.g.slice(0, 3).join(" · ")}` : "");
            b.style.opacity = "1";
          } else b.style.opacity = "0";
        }
        // Images animées : l'atlas est figé, on joue le fichier d'origine sur
        // la seule image survolée.
        const g = anime.current;
        if (g) {
          if (i >= 0 && images[i].a) { g.src = getImageUrl(images[i].s); g.style.opacity = "1"; }
          else { g.style.opacity = "0"; g.removeAttribute("src"); }
        }
        if (!geste) el.style.cursor = i >= 0 ? "pointer" : "grab";
        reveiller();
      };

      // ── Focus (A9) ──────────────────────────────────────────────────────
      const focaliser = (i: number) => {
        if (i < 0) return;
        positionCourante(i, tmp);
        const v = new THREE.Vector3(tmp[0], tmp[1], tmp[2]).applyMatrix4(monde.matrixWorld);
        const k = uTaille.value;
        const d = distanceFocus(k * aFormat[i * 2], k * aFormat[i * 2 + 1], FOV, largeur / hauteur);
        inertie.theta = inertie.phi = inertie.px = inertie.py = 0; zoomAttente = 0;
        voler({ ...orbite, cx: v.x, cy: v.y, cz: v.z, d: Math.max(dMin(), d) }, VOL_FOCUS_S);
      };
      const recentrer = () => {
        inertie.theta = inertie.phi = inertie.px = inertie.py = 0; zoomAttente = 0;
        voler(vueDepart(), 0.8);
      };

      // ── Entrées (A2, A3) ────────────────────────────────────────────────
      const pointeurs = new Map<number, { x: number; y: number }>();
      let geste: {
        type: "rotation" | "pan" | "deux";
        x0: number; y0: number; depl: number; multiTouch: boolean; candidat: number; multi: boolean;
        long: number; longFait: boolean; tDernier: number; dist0: number; mx: number; my: number;
      } | null = null;
      const local = (e: { clientX: number; clientY: number }) => {
        const r = el.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
      };
      const couperVol = () => { vol = null; };
      const distDeux = () => {
        const [a, b] = [...pointeurs.values()];
        return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      };

      const onDown = (e: PointerEvent) => {
        const q = local(e);
        pointeurs.set(e.pointerId, q);
        try { el.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
        couperVol();
        inertie.theta = inertie.phi = inertie.px = inertie.py = 0;
        if (pointeurs.size === 2 && geste) {
          // Deuxième doigt : déplacement + pincement, et plus AUCUN clic possible.
          clearTimeout(geste.long);
          const dd = distDeux();
          geste = { ...geste, type: "deux", multiTouch: true, candidat: -1, dist0: dd.d, mx: dd.mx, my: dd.my };
          return;
        }
        if (pointeurs.size > 2) return;
        const souris = e.pointerType === "mouse";
        const type = souris && (e.button === 2 || e.button === 1 || e.shiftKey) ? "pan" : "rotation";
        // Test de désignation ICI, sur les coordonnées de l'évènement.
        const candidat = e.button === 0 || !souris ? designer(q.x, q.y) : -1;
        geste = {
          type, x0: q.x, y0: q.y, depl: 0, multiTouch: pointeurs.size > 1, candidat: pointeurs.size > 1 ? -1 : candidat,
          multi: e.shiftKey || e.ctrlKey || e.metaKey,
          long: 0, longFait: false, tDernier: performance.now(), dist0: 0, mx: q.x, my: q.y,
        };
        if (geste.candidat >= 0) {
          const g = geste;
          g.long = window.setTimeout(() => {
            if (geste !== g || g.depl > SEUIL_GESTE_PX || g.multiTouch) return;
            g.longFait = true;   // le relâchement NE désignera PAS
            focaliser(g.candidat);
          }, APPUI_LONG_MS);
        }
        el.style.cursor = "grabbing";
      };

      const onMove = (e: PointerEvent) => {
        const q = local(e);
        if (!geste) {
          if (e.pointerType === "mouse") majSurvol(designer(q.x, q.y));
          return;
        }
        const avant = pointeurs.get(e.pointerId);
        if (!avant) return;
        pointeurs.set(e.pointerId, q);
        const maintenant = performance.now();
        const dt = Math.max(1, maintenant - geste.tDernier) / 1000;
        geste.tDernier = maintenant;
        if (geste.type === "deux") {
          if (pointeurs.size < 2) return;
          const dd = distDeux();
          orbite = deplacer(orbite, dd.mx - geste.mx, dd.my - geste.my, hauteur, FOV);
          if (geste.dist0 > 0 && dd.d > 0) {
            orbite = zoomerVers(orbite, geste.dist0 / dd.d, (dd.mx / largeur) * 2 - 1, 1 - (dd.my / hauteur) * 2,
              largeur / hauteur, FOV, dMin(), dMax());
          }
          geste.dist0 = dd.d; geste.mx = dd.mx; geste.my = dd.my;
          reveiller();
          return;
        }
        if (pointeurs.size !== 1) return;
        const dx = q.x - avant.x, dy = q.y - avant.y;
        geste.depl = Math.max(geste.depl, Math.hypot(q.x - geste.x0, q.y - geste.y0));
        if (geste.depl > SEUIL_GESTE_PX) clearTimeout(geste.long);
        if (geste.type === "rotation") {
          const dTh = (-dx / largeur) * Math.PI * 1.2, dPh = (-dy / hauteur) * Math.PI;
          orbite = tourner(orbite, dTh, dPh);
          // Vitesse lissée, pour l'élan au relâchement.
          inertie.theta = inertie.theta * 0.5 + (dTh / dt) * 0.5;
          inertie.phi = inertie.phi * 0.5 + (dPh / dt) * 0.5;
        } else {
          orbite = deplacer(orbite, dx, dy, hauteur, FOV);
          inertie.px = inertie.px * 0.5 + (dx / dt) * 0.5;
          inertie.py = inertie.py * 0.5 + (dy / dt) * 0.5;
        }
        reveiller();
      };

      const finir = (e: PointerEvent, annule: boolean) => {
        pointeurs.delete(e.pointerId);
        try { el.releasePointerCapture(e.pointerId); } catch { /* déjà relâché */ }
        const g = geste;
        if (!g) return;
        if (pointeurs.size > 0) {
          // Un doigt reste après un pincement : il reprend la rotation, sans
          // jamais pouvoir redevenir un clic.
          if (g.type === "deux") {
            const [rest] = [...pointeurs.values()];
            geste = { ...g, type: "rotation", x0: rest.x, y0: rest.y, depl: SEUIL_GESTE_PX + 1 };
          }
          return;
        }
        clearTimeout(g.long);
        geste = null;
        el.style.cursor = survolIdx >= 0 ? "pointer" : "grab";
        // Élan seulement si le geste bougeait encore au moment du relâchement.
        if (performance.now() - g.tDernier > 80) inertie.theta = inertie.phi = inertie.px = inertie.py = 0;
        // Un glissement, un pincement ou un appui long N'EST PAS un clic.
        if (!annule && !g.multiTouch && !g.longFait && g.depl <= SEUIL_GESTE_PX && g.candidat >= 0
          && (e.pointerType !== "mouse" || e.button === 0)) {
          inertie.theta = inertie.phi = inertie.px = inertie.py = 0;
          onPickRef.current(images[g.candidat], e.clientX, e.clientY, { multi: g.multi || e.shiftKey || e.ctrlKey || e.metaKey });
        }
        reveiller();
      };
      const onUp = (e: PointerEvent) => finir(e, false);
      const onCancel = (e: PointerEvent) => finir(e, true);
      const onLeave = (e: PointerEvent) => { if (e.pointerType === "mouse" && !geste) majSurvol(-1); };
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        couperVol();
        const unite = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? hauteur : 1;
        // Pincement de pavé tactile (ctrlKey) : petits deltas, plus sensibles.
        zoomAttente += e.deltaY * unite * (e.ctrlKey ? 0.01 : 0.0012);
        const q = local(e);
        zoomNx = (q.x / largeur) * 2 - 1; zoomNy = 1 - (q.y / hauteur) * 2;
        reveiller();
      };
      const onMenu = (e: Event) => e.preventDefault();
      const onKey = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const k = e.key;
        if (k === "r" || k === "R" || k === "0") recentrer();
        else if (k === "f" || k === "F") focaliser(survolIdx);
        else if (k === "ArrowLeft" || k === "ArrowRight") { couperVol(); inertie.theta += (k === "ArrowLeft" ? 1 : -1) * 1.6; }
        else if (k === "ArrowUp" || k === "ArrowDown") { couperVol(); inertie.phi += (k === "ArrowUp" ? 1 : -1) * 1.2; }
        else if (k === "+" || k === "=") { couperVol(); zoomAttente -= 0.35; zoomNx = zoomNy = 0; }
        else if (k === "-" || k === "_") { couperVol(); zoomAttente += 0.35; zoomNx = zoomNy = 0; }
        else return;
        e.preventDefault();
        reveiller();
      };
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onCancel);
      el.addEventListener("pointerleave", onLeave);
      el.addEventListener("wheel", onWheel, { passive: false });
      el.addEventListener("contextmenu", onMenu);
      window.addEventListener("keydown", onKey);

      // ── Libellés : placement à chaque frame utile ───────────────────────
      const placerLibelles = () => {
        const mw = monde.matrixWorld.elements, vw = camera.matrixWorldInverse.elements;
        // Fondu de transition : les anciens s'effacent dans la première
        // moitié, les nouveaux apparaissent dans la seconde.
        const fIn = Math.max(0, Math.min(1, transition * 2 - 1));
        const fOut = Math.max(0, 1 - transition * 2);
        const rects: (RectLibelle | null)[] = [];
        const alphas: number[] = [];
        for (const e of etiquettes) {
          const { l } = e;
          if (!projeter(l.x, l.y, l.z, mw, vw, largeur, hauteur, FOV, p)) { rects.push(null); alphas.push(0); continue; }
          const wx = mw[0] * l.x + mw[4] * l.y + mw[8] * l.z + mw[12] - orbite.cx;
          const wy = mw[1] * l.x + mw[5] * l.y + mw[9] * l.z + mw[13] - orbite.cy;
          const wz = mw[2] * l.x + mw[6] * l.y + mw[10] * l.z + mw[14] - orbite.cz;
          const a = opaciteFocus(Math.hypot(wx, wy, wz), uR0.value, uR1.value) * (e.sortante ? fOut : fIn === 0 && transition >= 1 ? 1 : fIn);
          rects.push(a > 0.02 ? { x: p.x, y: p.y, w: e.w, h: e.h, priorite: (e.sortante ? 0 : 10) + e.imp * 5 - p.z / (rayon * 20) } : null);
          alphas.push(a);
          e.s.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
        }
        const vis = libellesVisibles(rects);
        etiquettes.forEach((e, k) => { e.s.style.opacity = vis[k] ? alphas[k].toFixed(3) : "0"; });
        if (transition >= 1 && etiquettes.some((e) => e.sortante)) {
          for (const e of etiquettes) if (e.sortante) e.s.remove();
          etiquettes = etiquettes.filter((e) => !e.sortante);
        }
      };

      // ── Frame ───────────────────────────────────────────────────────────
      function frame(instant: number) {
        rafId = 0;
        const dt = dernierInstant ? Math.min(0.1, (instant - dernierInstant) / 1000) : 1 / 60;
        dernierInstant = instant;
        let actif = false;
        uTemps.value = (performance.now() - debut) / 1000;

        // Premiers téléversements d'atlas : un par frame, jamais tous d'un coup.
        if (aInitialiser.length) {
          const a = aInitialiser.shift()!;
          renderer.initTexture(textures[a]);
          texPrete[a] = true;
          maillages[a].forEach((m) => (m.visible = true));
          actif = true;
        } else if (aMipmapper.length) {
          // Atlas complet : mipmaps générées UNE fois (A7), un atlas par frame.
          const a = aMipmapper.shift()!;
          if (!texMips[a]) { configurer(textures[a], true); textures[a].needsUpdate = true; texMips[a] = true; }
          actif = true;
        }
        if (peindreLot()) actif = true;

        if (vol) {
          vol.t = avancer(vol.t, dt, vol.duree);
          orbite = interpolerOrbite(vol.de, vol.vers, easeInOutCubic(vol.t));
          if (vol.t >= 1) vol = null;
          actif = true;
        }
        if (!geste) {
          if (Math.abs(inertie.theta) > 1e-3 || Math.abs(inertie.phi) > 1e-3) {
            orbite = tourner(orbite, inertie.theta * dt, inertie.phi * dt);
            const k = amortissement(0.9, dt);
            inertie.theta *= k; inertie.phi *= k;
            actif = true;
          } else inertie.theta = inertie.phi = 0;
          if (Math.abs(inertie.px) > 0.5 || Math.abs(inertie.py) > 0.5) {
            orbite = deplacer(orbite, inertie.px * dt, inertie.py * dt, hauteur, FOV);
            const k = amortissement(0.88, dt);
            inertie.px *= k; inertie.py *= k;
            actif = true;
          } else inertie.px = inertie.py = 0;
        }
        if (Math.abs(zoomAttente) > 1e-4) {
          const part = zoomAttente * (1 - amortissement(0.72, dt));
          orbite = zoomerVers(orbite, Math.exp(part), zoomNx, zoomNy, largeur / hauteur, FOV, dMin(), dMax());
          zoomAttente -= part;
          actif = true;
        }
        // Transition de mode : 2,0 s quel que soit le rafraîchissement (A8).
        if (transition < 1) {
          transition = avancer(transition, dt, TRANSITION_S);
          uT.value = easeInOutCubic(transition);
          actif = true;
        }
        if (uTemps.value < dernierNe + 0.5) actif = true;   // fondus d'apparition

        if (actif || sale) {
          sale = false;
          appliquerCamera();
          majDetails();
          majSlots();
          placerLibelles();
          renderer.render(scene, camera);
        }
        if (actif || prets.length || aInitialiser.length || aMipmapper.length) reveiller();
      }

      // ── Changement de mode : UNE écriture de tampon, le shader fait le reste.
      const appliquerMode = (m: CloudMode) => {
        const { points, labels } = calculerDisposition(images, m);
        const t = uT.value;
        for (let j = 0; j < n * 3; j++) aPosA[j] = aPosA[j] + (aPosB[j] - aPosA[j]) * t;
        for (let i = 0; i < n; i++) {
          aPosB[i * 3] = points[i].x; aPosB[i * 3 + 1] = points[i].y; aPosB[i * 3 + 2] = points[i].z;
        }
        uT.value = 0;
        transition = 0;
        marquer("aPosA"); marquer("aPosB");
        mesurerNuage();
        creerLibelles(labels);
        voler({ ...vueDepart(), theta: orbite.theta, phi: orbite.phi }, TRANSITION_S);
      };
      const majDeja = () => {
        for (let i = 0; i < n; i++) aDim[i] = dejaRef.current.has(images[i].id) ? 1 : 0;
        marquer("aDim"); reveiller();
      };
      const majSel = () => {
        for (let i = 0; i < n; i++) aSel[i] = selRef.current.has(images[i].id) ? 1 : 0;
        marquer("aSel"); reveiller();
      };
      let modeCourant = modeRef.current;
      api.current = {
        mode: (m) => { if (m !== modeCourant) { modeCourant = m; appliquerMode(m); } },
        deja: majDeja, sel: majSel, recentrer,
      };
      // Taille des vignettes : réglée par le popup via un évènement DOM.
      const surTaille = (e: Event) => { uTaille.value = (e as CustomEvent<number>).detail; mesurerNuage(); reveiller(); };
      el.addEventListener("cloud-taille", surTaille);
      // Taille déjà choisie avant le montage (réouverture du nuage) : lue sur le conteneur du modal.
      const tailleInit = Number(el.closest<HTMLElement>("[data-taille]")?.dataset.taille);
      if (Number.isFinite(tailleInit) && tailleInit > 0) uTaille.value = tailleInit;

      majDeja(); majSel();
      redim();
      orbite = vueDepart();
      const ro = new ResizeObserver(redim);
      ro.observe(el);
      reveiller();

      nettoyer = () => {
        cancelAnimationFrame(rafId);
        ro.disconnect();
        if (geste) clearTimeout(geste.long);
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onCancel);
        el.removeEventListener("pointerleave", onLeave);
        el.removeEventListener("wheel", onWheel);
        el.removeEventListener("contextmenu", onMenu);
        el.removeEventListener("cloud-taille", surTaille);
        window.removeEventListener("keydown", onKey);
        api.current = null;
        for (const { d } of prets) d?.src.close?.();
        prets.length = 0;
        couche.current?.replaceChildren();
        // Libération EXPLICITE de la mémoire vidéo (les canvas d'atlas, eux,
        // restent en cache pour la prochaine ouverture).
        textures.forEach((t) => t.dispose());
        for (const d of new Set(details.values())) d.tex?.dispose();
        geos.forEach((g) => g.dispose());
        slots.forEach((s) => s.ms.forEach((m) => m.geometry.dispose()));
        materiaux.forEach((m) => m.dispose());
        geoFond.dispose(); matFond.dispose(); geoE.dispose(); matE.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
        renderer.domElement.remove();
      };
    })();

    return () => { abort.abort(); nettoyer?.(); };
  }, [images]);

  // Mode, assombrissement et sélection passent par l'API impérative : remonter
  // la scène rechargerait les atlas pour un simple déplacement de points.
  useEffect(() => { modeRef.current = mode; api.current?.mode(mode); }, [mode]);
  useEffect(() => { dejaRef.current = dejaPosees; api.current?.deja(); }, [dejaPosees]);
  useEffect(() => { selRef.current = selection; api.current?.sel(); }, [selection]);

  return (
    <div ref={racine} className="absolute inset-0 select-none">
      <div ref={hote} data-cloud className="absolute inset-0 touch-none" style={{ cursor: "grab" }} />
      <div ref={couche} className="pointer-events-none absolute inset-0 overflow-hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={anime}
        alt=""
        className="pointer-events-none absolute bottom-16 left-1/2 -translate-x-1/2 max-h-56 max-w-[45%] rounded-lg shadow-2xl ring-1 ring-white/10 transition-opacity duration-150"
        style={{ opacity: 0 }}
      />
      <div
        ref={bulle}
        className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-default)] px-3 py-1.5 text-xs text-[var(--text-primary)] max-w-[70%] truncate transition-opacity duration-150"
        style={{ opacity: 0 }}
      />
      <button
        type="button"
        onClick={() => api.current?.recentrer()}
        title="Recentrer (R)"
        className="absolute bottom-4 left-4 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-default)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-base)] transition-colors"
      >
        Recentrer
      </button>
    </div>
  );
}
