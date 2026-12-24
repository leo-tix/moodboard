import { Suspense } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { Sidebar } from "@/components/layout/Sidebar";
import { BottomNav } from "@/components/layout/BottomNav";
import { MainArea } from "@/components/layout/MainArea";
import { GlobalUploadProvider } from "@/components/upload/GlobalUploadProvider";
import { PageTransition } from "@/components/layout/PageTransition";
import { TopProgressBar } from "@/components/layout/TopProgressBar";
import { OfflineSyncBoot } from "@/components/offline/OfflineSyncBoot";

/** Heure du rendu (hors du composant : lecture impure). */
const heure = () => Date.now();

export default async function AppLayout({
  children,
  modal,
}: {
  children: React.ReactNode;
  modal: React.ReactNode;
}) {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");

  // Nom + avatar pour le pied de la sidebar (re-requêté à chaque navigation,
  // donc reflète immédiatement un changement de profil via router.refresh()).
  const user = await db.user.findUnique({
    where: { id: session.user.id },
    select: { name: true, email: true, image: true },
  });

  return (
    // pt = safe-area-inset-top : en PWA standalone (iPad/iPhone ajoutés à
    // l'écran d'accueil), viewport-fit=cover fait passer le contenu SOUS la
    // barre d'état iOS (heure/batterie). On décale tout le shell (sidebar +
    // contenu) sous la barre d'état ; la bande ainsi libérée reste en bg-base.
    // Nul effet en navigateur classique (l'inset y vaut 0). Retour iPad 2026-07-20.
    <div
      className="flex h-dvh bg-[var(--bg-base)] overflow-hidden"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      {/* Barre de progression de navigation (retour visuel instantané au clic) */}
      <Suspense fallback={null}><TopProgressBar /></Suspense>

      {/* Sidebar — desktop only */}
      <Sidebar
        user={{
          name: user?.name ?? null,
          email: user?.email ?? "",
          image: user?.image ?? null,
        }}
      />

      {/* Main content — réserve sous md pour la bottom nav, sauf dans
          l'éditeur de planche où elle est masquée (voir MainArea). */}
      <MainArea>
        <GlobalUploadProvider>
          <PageTransition>{children}</PageTransition>
        </GlobalUploadProvider>
      </MainArea>

      {/* Bottom nav — mobile only */}
      <BottomNav />

      {/* Rattrapage hors ligne pour TOUTE l'application : sans ça, ni l'outbox
          ni les visites locales ne repartaient si l'on rouvrait la PWA
          ailleurs que sur /hors-ligne. */}
      <OfflineSyncBoot compte={session.user.id} rendu={heure()} />

      {/* Intercepted modal (e.g. /library/[id] opened from library grid) */}
      {modal}
    </div>
  );
}
