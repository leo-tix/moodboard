import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { Link2 } from "lucide-react";
import { db } from "@/lib/db";
import { auth } from "@/auth";
import { resolveAccess, canView } from "@/lib/access/resolve";
import { MoodboardViewer } from "@/components/moodboard/MoodboardViewer";
import { getImageUrl } from "@/lib/storage/urls";
import { isSafeStorageKey } from "@/lib/validators/moodboard";
import type { CanvasElement } from "@/lib/moodboard/types";

interface Props { params: Promise<{ token: string }> }

// Lecture mémoïsée par requête (React cache) : generateMetadata et la page
// partagent le même aller-retour DB.
const loadSharedBoard = cache(async (token: string) =>
  db.moodboard.findUnique({
    where: { shareToken: token },
    select: {
      id: true,
      title: true,
      canvasData: true,
      background: true,
      previewKey: true,
      shareToken: true,
      shareExpiry: true,
      allowComments: true,
      _count: { select: { comments: true } },
    },
  }),
);

const isExpired = (expiry: Date | null) => !!expiry && expiry < new Date();

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const board = await loadSharedBoard(token);
  // Lien invalide ou expiré : aucun détail de la planche dans les métadonnées.
  if (!board || isExpired(board.shareExpiry)) {
    return { title: "Lien de partage", robots: { index: false, follow: false } };
  }
  const title = board.title?.trim() || "Planche partagée";
  const image =
    board.previewKey && isSafeStorageKey(board.previewKey) ? getImageUrl(board.previewKey) : null;
  return {
    title,
    robots: { index: false, follow: false },
    openGraph: {
      title,
      type: "website",
      ...(image ? { images: [{ url: image }] } : {}),
    },
  };
}

/** Page sobre affichée à la place d'un 404 brut pour un lien inutilisable. */
function LinkUnavailable({ message, detail }: { message: string; detail: string }) {
  return (
    <main className="min-h-screen bg-[var(--bg-base)] flex items-center justify-center px-6">
      <div className="max-w-sm w-full text-center rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-8 py-10">
        <div className="mx-auto mb-5 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
          <Link2 size={18} aria-hidden />
        </div>
        <h1 className="text-base font-medium text-[var(--text-primary)]">{message}</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">{detail}</p>
        <Link
          href="/"
          className="mt-6 inline-block text-sm text-[var(--accent)] hover:underline underline-offset-4"
        >
          Retour à l&apos;accueil
        </Link>
      </div>
    </main>
  );
}

export default async function SharePage({ params }: Props) {
  const { token } = await params;

  const moodboard = await loadSharedBoard(token);

  // Lien inexistant ou révoqué (jeton régénéré/supprimé)
  if (!moodboard) {
    return (
      <LinkUnavailable
        message="Ce lien n'est plus valide"
        detail="Il a peut-être été désactivé par la personne qui l'a partagé."
      />
    );
  }

  // Lien expiré
  if (isExpired(moodboard.shareExpiry)) {
    return (
      <LinkUnavailable
        message="Ce lien a expiré"
        detail="Demande un nouveau lien à la personne qui t'a partagé cette planche."
      />
    );
  }

  // Un visiteur CONNECTÉ qui a par ailleurs accès à la planche commente sous
  // son identité de compte plutôt qu'en invité anonyme — c'est ce qui fait que
  // le propriétaire se reconnaît quand il vérifie le rendu de son propre lien.
  // La condition doit coller à celle du serveur (resolveCommentContext) : un
  // membre connecté SANS accès reste un invité, comme n'importe qui d'autre.
  const session = await auth();
  const access = session?.user?.id
    ? await resolveAccess("MOODBOARD", moodboard.id, session.user.id)
    : null;
  const viewer = canView(access)
    ? await db.user.findUnique({
        where: { id: session!.user!.id! },
        select: { id: true, name: true, username: true },
      })
    : null;

  // Le panneau est monté si les retours sont ouverts OU si la planche porte
  // déjà des commentaires (un fil reste lisible après refermeture).
  const commentsMounted = moodboard.allowComments || moodboard._count.comments > 0;

  return (
    <div className="min-h-screen bg-[var(--bg-base)]">
      <MoodboardViewer
        data={{
          id: moodboard.id,
          title: moodboard.title,
          canvasData: moodboard.canvasData as CanvasElement[],
          background: moodboard.background,
        }}
        comments={
          commentsMounted
            ? {
                shareToken: token,
                allowComments: moodboard.allowComments,
                viewerName: viewer ? viewer.name || (viewer.username ? `@${viewer.username}` : "Membre") : null,
                isOwner: access === "owner",
              }
            : undefined
        }
        // Connecté → ses propres images de la planche ouvrent leur fiche
        // bibliothèque au clic droit ; anonyme → rien (pas de requête).
        libraryAccess={!!session?.user?.id}
      />
    </div>
  );
}
