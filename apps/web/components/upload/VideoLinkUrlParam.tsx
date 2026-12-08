"use client";

import { useSearchParams } from "next/navigation";
import { VideoLinkImportClient } from "@/components/upload/VideoLinkImportClient";

export function VideoLinkUrlParam() {
  const params = useSearchParams();
  // Cible de partage mobile : selon l'appli source, le lien arrive dans
  // `url` OU seulement dans `text` (souvent "Regarde ça https://… ") —
  // VideoLinkImportClient en extrait la 1re URL http(s).
  const url = params.get("url") || params.get("text") || undefined;
  return <VideoLinkImportClient initialUrl={url} />;
}
