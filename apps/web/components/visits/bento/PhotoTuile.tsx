"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { getThumbnailUrl } from "@/lib/storage/urls";
import { AUCUN_APERCU, type ApercusLocaux } from "@/lib/offline/apercus";

/** Vignettes de ce qui a été capturé sur cet appareil. Fournies par le carnet
 *  éditable ; absentes ailleurs (page publique). */
const Ctx = createContext<ApercusLocaux>(AUCUN_APERCU);
export const ApercusLocauxProvider = Ctx.Provider;
export const useApercusLocaux = () => useContext(Ctx);

// Photo d'une tuile, sur DEUX couches : l'aperçu local dessous, l'image du
// serveur dessus dès qu'elle est chargée. L'aperçu fait la jonction quand une
// capture vient d'arriver (pas de blanc), et remplace l'image quand le réseau
// manque — au lieu de l'icône d'image cassée du navigateur.
export function PhotoTuile({ id, thumbnailKey, alt, fitContain }: {
  id: string; thumbnailKey: string | null; alt: string; fitContain: boolean;
}) {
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
    if (img.naturalWidth > 0) setChargee(distante);
    else if (img.currentSrc) setRatee(distante);
  }, [distante]);

  useEffect(() => {
    if (!ratee) return;
    const reessayer = () => setRatee(null);
    window.addEventListener("online", reessayer);
    const iv = window.setInterval(reessayer, 30_000);
    return () => { window.removeEventListener("online", reessayer); window.clearInterval(iv); };
  }, [ratee]);

  const cadre = (enfant: React.ReactNode, cle: string) => fitContain
    // Ratio d'origine : image entière, marge + coins arrondis.
    ? <div key={cle} className="absolute inset-0 flex items-center justify-center p-2">{enfant}</div>
    : enfant;
  const cls = fitContain
    ? "max-w-full max-h-full w-auto h-auto object-contain rounded-xl"
    : "absolute inset-0 w-full h-full object-cover";
  const montree = !!distante && chargee === distante;

  if (!local && (!distante || ratee === distante)) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-3 text-center text-[var(--text-tertiary)]">
        {distante && <ImageOff size={16} strokeWidth={1.75} aria-hidden />}
        <span className="text-[11px] leading-snug">{distante ? "Image visible une fois en ligne" : "—"}</span>
      </div>
    );
  }
  return (
    <>
      {local && !(montree && fitContain) && cadre(
        // eslint-disable-next-line @next/next/no-img-element
        <img key="locale" src={local} alt={montree ? "" : alt} aria-hidden={montree || undefined} draggable={false} className={cls} />, "locale",
      )}
      {distante && ratee !== distante && cadre(
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key="distante"
          ref={imgRef}
          src={getThumbnailUrl(distante)}
          alt={local && !montree ? "" : alt}
          loading="lazy"
          draggable={false}
          onLoad={() => setChargee(distante)}
          onError={() => setRatee(distante)}
          className={cn(cls, local && !montree && "opacity-0")}
        />, "distante",
      )}
    </>
  );
}
