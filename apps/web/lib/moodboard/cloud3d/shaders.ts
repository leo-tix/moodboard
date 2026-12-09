// SHADERS DU NUAGE.
//
// Un seul code de vertex pour les vignettes d'atlas (attributs instanciés) et
// pour les textures dédiées de gros plan (mêmes noms, mais en uniformes) :
// les deux se superposent au pixel près parce qu'ils calculent la même chose.

import { OPACITE_LOIN } from "./math";

const ENTREES = ["vec3 aPosA", "vec3 aPosB", "vec4 aUvRect", "vec2 aFormat", "float aDim", "float aSel", "float aIdx", "float aT0", "float aCache"];

export function vertexVignette(detail: boolean): string {
  const q = detail ? "uniform" : "attribute";
  return `
${ENTREES.map((e) => `${q} ${e};`).join("\n")}
uniform float uHover;
uniform float uTaille;
uniform float uT;
uniform float uTemps;
uniform vec3 uCible;      // point regardé (focus), repère monde
uniform float uR0;        // opacité : rayon net
uniform float uR1;        // opacité : rayon estompé
uniform float uDistFocus; // profondeur du plan net (DOF)
uniform float uFlouMax;   // biais de mip maximal
uniform float uPxMonde;   // 2·tan(fov/2) / hauteur en px — taille d'un px à profondeur 1
varying vec2 vUv;
varying vec4 vRect;
varying vec2 vLocal;
varying vec2 vDemi;
varying float vBord;
varying float vAlpha;
varying float vDim;
varying float vSel;
varying float vSurvol;
varying float vFlou;
void main() {
  float charge = step(0.0, aT0) * (1.0 - aCache);
  if (charge < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float ne = clamp((uTemps - aT0) / 0.45, 0.0, 1.0);
  float survol = step(abs(aIdx - uHover), 0.5);
  float k = uTaille * (1.0 + survol * 0.4) * (0.85 + 0.15 * ne);
  vec3 pos = mix(aPosA, aPosB, uT);
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vec4 mv = viewMatrix * wp;
  float prof = max(-mv.z, 0.01);
  vec2 demi = 0.5 * k * aFormat;
  // Contour en PIXELS écran (sélection 3 px, survol 1,5 px) : lisible à
  // toutes les distances.
  float bordPx = aSel > 0.5 ? 3.5 : (survol > 0.5 ? 1.5 : 0.0);
  float bord = bordPx * prof * uPxMonde;
  vec2 local = position.xy * 2.0 * (demi + bord);
  mv.xy += local;
  vLocal = local;
  vDemi = demi;
  vBord = bord;
  vRect = aUvRect;
  vUv = aUvRect.xy + (local / demi * 0.5 + 0.5) * aUvRect.zw;
  // A10 : opacité selon la distance au point regardé.
  float dist = length(wp.xyz - uCible);
  float a = mix(1.0, ${OPACITE_LOIN.toFixed(3)}, smoothstep(uR0, uR1, dist));
  a = max(a, max(survol, aSel * 0.85));
  vAlpha = a * ne;
  // A11 : flou de profondeur par biais de mip — gratuit, aucune passe en plus.
  float ecart = abs(prof - uDistFocus) / max(uDistFocus, 1.0);
  vFlou = uFlouMax * smoothstep(0.3, 1.1, ecart) * (1.0 - survol);
  vDim = aDim;
  vSel = aSel;
  vSurvol = survol;
  gl_Position = projectionMatrix * mv;
}`;
}

/**
 * `passe` 0 : pixels pleinement opaques, avec écriture de profondeur.
 * `passe` 1 : tout le reste (images estompées, bords adoucis), mélangé
 * par-dessus sans écrire la profondeur. Aucun tri n'est nécessaire et une
 * image estompée ne masque jamais celles qui sont derrière elle.
 */
export function fragmentVignette(passe: 0 | 1): string {
  return `
uniform sampler2D uTex;
uniform vec2 uTexel;      // demi-texel, pour ne jamais lire la gouttière
uniform vec3 uCouleurSel;
uniform vec3 uCouleurSurvol;
varying vec2 vUv;
varying vec4 vRect;
varying vec2 vLocal;
varying vec2 vDemi;
varying float vBord;
varying float vAlpha;
varying float vDim;
varying float vSel;
varying float vSurvol;
varying float vFlou;
float sdBoite(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
void main() {
  // A12 : coins arrondis CIRCULAIRES, calculés dans l'espace réel du quad
  // (donc au vrai ratio), rayon proportionnel au petit côté.
  float r = 0.09 * min(vDemi.x, vDemi.y);
  float sd = sdBoite(vLocal, vDemi, r);
  float aa = fwidth(sd) * (0.75 + vFlou * 1.2);
  float dedans = 1.0 - smoothstep(-aa, aa, sd);
  vec2 lo = min(vRect.xy, vRect.xy + vRect.zw) + uTexel;
  vec2 hi = max(vRect.xy, vRect.xy + vRect.zw) - uTexel;
  vec4 c = texture2D(uTex, clamp(vUv, lo, hi), vFlou);
  vec3 rgb = c.rgb;
  float gris = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(rgb, vec3(gris), vDim * 0.65);
  float alpha = c.a * dedans * vAlpha * (1.0 - 0.5 * vDim);
  // Contour (sélection / survol) dans la marge ajoutée autour de l'image.
  float anneau = 0.0;
  if (vBord > 0.0) {
    float ext = smoothstep(vBord * 0.15 - aa, vBord * 0.15 + aa, sd) * (1.0 - smoothstep(vBord - aa, vBord + aa, sd));
    anneau = ext;
  }
  vec3 ac = vSel > 0.5 ? uCouleurSel : uCouleurSurvol;
  vec3 col = mix(rgb, ac, anneau);
  alpha = max(alpha, anneau);
  ${passe === 0 ? "if (alpha < 0.996) discard;" : "if (alpha >= 0.996 || alpha < 0.004) discard;"}
  gl_FragColor = vec4(col, ${passe === 0 ? "1.0" : "alpha"});
  #include <colorspace_fragment>
}`;
}

// ── A13 : fond façon HDRI ────────────────────────────────────────────────
// Dégradé selon la DIRECTION de vue : il tourne avec la caméra et donne un
// repère d'orientation. À l'horizon, côté opposé à la lueur, c'est EXACTEMENT
// la couleur de la page (A1).
export const VS_FOND = `
varying vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }`;

export const FS_FOND = `
uniform mat4 uInvProj;
uniform mat4 uCamMonde;
uniform vec3 uFond;
uniform vec3 uZenith;
uniform vec3 uNadir;
uniform vec3 uLueur;
uniform vec3 uDirLueur;
varying vec2 vNdc;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize((uCamMonde * vec4(normalize(v.xyz / v.w), 0.0)).xyz);
  vec3 col = uFond;
  col = mix(col, uZenith, smoothstep(0.0, 1.0, dir.y) * 0.9);
  col = mix(col, uNadir, smoothstep(0.0, 1.0, -dir.y) * 0.8);
  col = mix(col, uLueur, pow(max(dot(dir, uDirLueur), 0.0), 6.0) * 0.8);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
  // Tramage d'un demi-niveau : pas de bandes dans un dégradé aussi doux.
  gl_FragColor.rgb += (hash(gl_FragCoord.xy) - 0.5) * 0.9 / 255.0;
}`;

// Champ de points fixes dans le monde : parallaxe et repère de mouvement.
export const VS_ETOILES = `
attribute float aTaille;
uniform float uPixelRatio;
uniform float uEch;       // rayon du nuage : la taille apparente en dépend
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aTaille * uPixelRatio * clamp(uEch * 3.5 / -mv.z, 0.6, 1.6);
  vA = clamp(uEch * 3.0 / -mv.z, 0.35, 1.0);
  gl_Position = projectionMatrix * mv;
}`;

export const FS_ETOILES = `
uniform vec3 uCouleur;
uniform float uOpacite;
varying float vA;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float a = smoothstep(0.5, 0.15, length(p)) * uOpacite * vA;
  if (a < 0.01) discard;
  gl_FragColor = vec4(uCouleur, a);
  #include <colorspace_fragment>
}`;
