"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { getImageUrl, getThumbnailUrl } from "@/lib/storage/urls";
import { perteAuRemplissage } from "@/lib/visits/grilleOrdre";
import { AUCUN_APERCU, type ApercusLocaux } from "@/lib/offline/apercus";

/** Vignettes de ce qui a été capturé sur cet appareil. Fournies par le carnet
 *  éditable ; absentes ailleurs (page publique). */
const Ctx = createContext<ApercusLocaux>(AUCUN_APERCU);
export const ApercusLocauxProvider = Ctx.Provider;
export const useApercusLocaux = () => useContext(Ctx);

/** En dessous, remplir la tuile ne coûte qu'un liseré : pas de marges. */
const PERTE_ACCEPTEE = 0.1;
/** Tuile taillée pour l'image : seul un arrondi de pixel les sépare, sauf
 *  quand la hauteur est plafonnée par l'écran. */
const ARRONDI = 0.02;
/** THUMB_WIDTH de lib/image/process.ts, en px CSS. */
const LARGEUR_VIGNETTE = 600;

// Photo d'une tuile, sur DEUX couches : l'aperçu local dessous, l'image du
// serveur dessus dès qu'elle est chargée. L'aperçu fait la jonction quand une
// capture vient d'arriver (pas de blanc), et remplace l'image quand le réseau
// manque — au lieu de l'icône d'image cassée du navigateur.
//
// `cadrage` : « marge » = ratio d'origine demandé par l'utilisateur ; « remplir »
// = format choisi, l'image couvre la tuile ; « entiere » = seule sur sa rangée ;
// « auto » = petite tuile sans format choisi. Une image qui ne peut pas remplir
// sans perdre se pose entière sur le fond, avec la même marge que « ratio
// d'origine ».
export function PhotoTuile({ id, thumbnailKey, grandeCle, alt, cadrage, rapport, onRapport }: {
  id: string; thumbnailKey: string | null; alt: string;
  /** Image pleine définition, pour une tuile plus large que la vignette. */
  grandeCle?: string | null;
  cadrage: "marge" | "remplir" | "entiere" | "auto";
  /** Largeur / hauteur, si on le connaît. */
  rapport?: number;
  onRapport?: (rapport: number) => void;
}) {
  const cadreRef = useRef<HTMLSpanElement>(null);
  const [rapportCadre, setRapportCadre] = useState<number | null>(null);
  const [largeur, setLargeur] = useState(0);
  useLayoutEffect(() => {
    const el = cadreRef.current;
    if (!el) return;
    const mesurer = () => { if (el.clientHeight) { setRapportCadre(el.clientWidth / el.clientHeight); setLargeur(el.clientWidth); } };
    mesurer();
    const ro = new ResizeObserver(mesurer);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // La vignette fait 600 px : au-delà, elle serait agrandie et molle (photo seule
  // sur sa rangée, iPad ou ordinateur). La grande image la remplace alors ; pas
  // sur téléphone, où elle coûterait trop de données en salle. Absente du cache
  // hors ligne, elle rend la main à la vignette.
  const [grandeRatee, setGrandeRatee] = useState<string | null>(null);
  const grande = largeur > LARGEUR_VIGNETTE && grandeCle && grandeCle !== grandeRatee ? grandeCle : null;
  const lireRapport = (img: HTMLImageElement) => {
    if (img.naturalWidth > 0 && img.naturalHeight > 0) onRapport?.(img.naturalWidth / img.naturalHeight);
  };
  const perte = rapport && rapportCadre ? perteAuRemplissage(rapport, rapportCadre) : 1;
  const fitContain = cadrage === "marge"
    || (cadrage === "auto" && perte > PERTE_ACCEPTEE)
    || (cadrage === "entiere" && perte > ARRONDI);

  const apercus = useApercusLocaux();
  // Capture encore sur l'appareil : sa « clé » EST l'aperçu.
  const provisoire = !!thumbnailKey?.startsWith("blob:");
  const local = provisoire ? thumbnailKey : apercus.url(id, thumbnailKey);
  const distante = provisoire ? null : thumbnailKey;

  const [chargee, setChargee] = useState<string | null>(null);
  const [ratee, setRatee] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  // Rendu serveur : l'échec a pu avoir lieu avant que React n'écoute.
  useEffect(() => {
    const img = imgRef.current;
    if (!img?.complete || !distante) return;
    if (img.naturalWidth > 0) { setChargee(distante); lireRapport(img); }
    else if (img.currentSrc) setRatee(distante);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lireRapport ne lit que l'image
  }, [distante]);

  useEffect(() => {
    if (!ratee) return;
    const reessayer = () => setRatee(null);
    window.addEventListener("online", reessayer);
    const iv = window.setInterval(reessayer, 30_000);
    return () => { window.removeEventListener("online", reessayer); window.clearInterval(iv); };
  }, [ratee]);

  // Même élément dans les deux cadrages : passer de l'un à l'autre ne recharge
  // pas l'image.
  const cadre = (enfant: React.ReactNode, cle: string) => (
    <div key={cle} className={cn("absolute inset-0", fitContain && "flex items-center justify-center p-2")}>{enfant}</div>
  );
  const fond = <span ref={cadreRef} aria-hidden className="absolute inset-0 bg-[var(--bg-elevated)]" />;
  const cls = fitContain
    // Le côté qui touche le cadre est imposé : une vignette plus petite que la
    // tuile flotterait sinon au milieu.
    ? cn("max-w-full max-h-full object-contain rounded-xl",
      rapport && rapportCadre ? (rapport < rapportCadre ? "h-full w-auto" : "w-full h-auto") : "w-auto h-auto")
    : "w-full h-full object-cover";
  const montree = !!distante && chargee === distante;

  if (!local && (!distante || ratee === distante)) {
    return (
      <>
      {fond}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-3 text-center text-[var(--text-secondary)]">
        {distante && <ImageOff size={16} strokeWidth={1.75} aria-hidden />}
        <span className="text-[11px] leading-snug">{distante ? "Image visible une fois en ligne" : "—"}</span>
      </div>
      </>
    );
  }
  return (
    <>
      {fond}
      {local && !(montree && fitContain) && cadre(
        // eslint-disable-next-line @next/next/no-img-element
        <img key="locale" src={local} alt={montree ? "" : alt} aria-hidden={montree || undefined} draggable={false} onLoad={(e) => lireRapport(e.currentTarget)} className={cls} />, "locale",
      )}
      {distante && ratee !== distante && cadre(
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key="distante"
          ref={imgRef}
          src={grande ? getImageUrl(grande) : getThumbnailUrl(distante)}
          alt={local && !montree ? "" : alt}
          loading="lazy"
          draggable={false}
          onLoad={(e) => { setChargee(distante); lireRapport(e.currentTarget); }}
          onError={() => { if (grande) setGrandeRatee(grande); else setRatee(distante); }}
          className={cn(cls, local && !montree && "opacity-0")}
        />, "distante",
      )}
    </>
  );
}
