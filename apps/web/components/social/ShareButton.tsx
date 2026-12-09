"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Share2, X, Lock, Users, Globe, Search, Check, Link2, MessageSquare, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { UserAvatar } from "@/components/social/UserAvatar";

type Visibility = "PRIVATE" | "CONNECTIONS" | "PUBLIC";
type Role = "VIEWER" | "EDITOR";
type UserLite = { id: string; name: string | null; username: string | null; image: string | null };
type Grant = { user: UserLite; role: Role };

const VIS: { key: Visibility; label: string; hint: string; icon: typeof Lock }[] = [
  { key: "PRIVATE", label: "Privé", hint: "Toi seul", icon: Lock },
  { key: "CONNECTIONS", label: "Connexions", hint: "Tes connexions", icon: Users },
  { key: "PUBLIC", label: "Public", hint: "Tous les membres", icon: Globe },
];

// Panneau de partage unifié : visibilité (Privé/Connexions/Public) + accès
// nominatifs (personnes + rôle). `resource` = segment d'URL (moodboards/visits/
// collections). `allowEditor` : proposer le rôle Éditeur (co-édition câblée).
// `canManage` (défaut true) : à false (ex. éditeur non propriétaire), le panneau
// n'affiche qu'un message + le lien public s'il est connu, sans aucun réglage.
// `initialPublicToken` (optionnel) : jeton du lien public déjà connu de l'appelant.

/** Copie dans le presse-papiers, avec repli execCommand (HTTP, vieux Safari,
 *  permission refusée). Renvoie false si aucune méthode n'a fonctionné. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* on tente le repli ci-dessous */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function ShareButton({
  resource,
  id,
  allowEditor = false,
  label = "Partager",
  canManage = true,
  initialPublicToken = null,
  labelClassName,
  buttonClassName,
}: {
  resource: string;
  id: string;
  allowEditor?: boolean;
  label?: string;
  canManage?: boolean;
  initialPublicToken?: string | null;
  /** Classes du libellé (ex. `hidden lg:inline` : icône seule sur tablette). */
  labelClassName?: string;
  /** Classes ajoutées au bouton (ex. cibles tactiles agrandies). */
  buttonClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>("PRIVATE");
  const [grants, setGrants] = useState<Grant[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<UserLite[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [publicToken, setPublicToken] = useState<string | null>(initialPublicToken);
  // Commentaires d'invités — planches uniquement (null = sans objet ici).
  const [allowComments, setAllowComments] = useState<boolean | null>(null);
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  // Erreur réseau visible (action refusée ou serveur injoignable).
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fail = (msg: string) => setError(msg);

  // Lien public (token) : uniquement planches (/share) et visites (/carnet).
  const publicPrefix = resource === "moodboards" ? "/share/" : resource === "visits" ? "/carnet/" : null;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/share/${resource}/${id}`);
      if (r.ok) {
        const d = await r.json();
        setVisibility(d.visibility ?? "PRIVATE");
        setGrants(d.grants ?? []);
        setPublicToken(d.publicToken ?? null);
        setAllowComments(d.allowComments ?? null);
      } else if (canManage) {
        setError("Impossible de charger les réglages de partage.");
      }
    } catch {
      // Hors gestion (canManage=false), l'échec est attendu : on garde le jeton connu.
      if (canManage) setError("Connexion impossible — réessaie.");
    } finally { setLoading(false); }
  }, [resource, id, canManage]);

  const togglePublicLink = async (create: boolean) => {
    setError(null);
    try {
      const r = await fetch(`/api/${resource}/${id}/share`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expiry: create ? "never" : null }) });
      if (r.ok) { const d = await r.json(); setPublicToken(d.shareToken ?? null); }
      else fail(create ? "Création du lien impossible." : "Révocation du lien impossible.");
    } catch {
      fail("Connexion impossible — réessaie.");
    }
  };
  // Le réglage vit sur la planche, pas sur le lien : il survit à une
  // révocation puis recréation du lien public.
  const toggleComments = async (next: boolean) => {
    setAllowComments(next); // optimiste — l'interrupteur doit répondre au doigt
    setError(null);
    try {
      const r = await fetch(`/api/${resource}/${id}/share`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allowComments: next }) });
      if (!r.ok) { setAllowComments(!next); fail("Réglage des commentaires non enregistré."); }
    } catch {
      setAllowComments(!next);
      fail("Connexion impossible — réessaie.");
    }
  };
  const copyLink = async () => {
    if (!publicToken || !publicPrefix) return;
    const ok = await copyText(`${window.location.origin}${publicPrefix}${publicToken}`);
    setCopied(ok ? "ok" : "fail");
    setTimeout(() => setCopied(null), ok ? 1500 : 2500);
  };

  useEffect(() => {
    if (!open) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      if (!q.trim()) { setResults([]); return; }
      try {
        const r = await fetch(`/api/members?q=${encodeURIComponent(q.trim())}`);
        if (r.ok) setResults((await r.json()).members ?? []);
      } catch { /* recherche best-effort : la liste reste simplement vide */ }
    }, 300);
  }, [q, open]);

  const changeVisibility = async (v: Visibility) => {
    const prev = visibility;
    setVisibility(v); // optimiste, annulé en cas d'échec
    setError(null);
    try {
      const r = await fetch(`/api/share/${resource}/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ visibility: v }) });
      if (!r.ok) { setVisibility(prev); fail("Visibilité non modifiée."); }
    } catch {
      setVisibility(prev);
      fail("Connexion impossible — réessaie.");
    }
  };
  const addGrant = async (userId: string, role: Role) => {
    setBusy(userId);
    setError(null);
    try {
      const r = await fetch(`/api/share/${resource}/${id}/grants`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId, role }) });
      if (!r.ok) fail("Accès non ajouté.");
      await load();
    } catch {
      fail("Connexion impossible — réessaie.");
    } finally { setBusy(null); }
  };
  const removeGrant = async (userId: string) => {
    setBusy(userId);
    setError(null);
    try {
      const r = await fetch(`/api/share/${resource}/${id}/grants`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) });
      if (!r.ok) fail("Accès non retiré.");
      await load();
    } catch {
      fail("Connexion impossible — réessaie.");
    } finally { setBusy(null); }
  };

  const grantedIds = new Set(grants.map((g) => g.user.id));

  // Envoi de la ressource en message à un membre (partage via messagerie).
  const grantResourceEnum = resource === "moodboards" ? "MOODBOARD" : resource === "visits" ? "VISIT" : "COLLECTION";
  const [sentTo, setSentTo] = useState<string | null>(null);
  const sendResource = async (userId: string) => {
    setBusy(userId);
    setError(null);
    try {
      const r = await fetch("/api/conversations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) });
      const d = await r.json().catch(() => ({}));
      if (!d.conversationId) { fail("Envoi impossible."); return; }
      const m = await fetch(`/api/conversations/${d.conversationId}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sharedResource: grantResourceEnum, sharedResourceId: id }) });
      if (!m.ok) { fail("Envoi impossible."); return; }
      setSentTo(userId);
      setTimeout(() => setSentTo(null), 1500);
    } catch {
      fail("Connexion impossible — réessaie.");
    } finally { setBusy(null); }
  };

  return (
    <>
      <button
        type="button"
        // Chargement déclenché à l'ouverture (pas dans un effet : évite un rendu en cascade).
        onClick={() => { setError(null); setOpen(true); void load(); }}
        title={label}
        aria-label={label}
        className={cn("inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] transition-colors", buttonClassName)}
      >
        <Share2 size={14} strokeWidth={2} /> <span className={labelClassName}>{label}</span>
      </button>

      {/* PORTAL vers <body> : le panneau est `fixed`, mais un ancêtre appliquant
          `backdrop-filter`, `transform` ou `filter` devient un BLOC CONTENEUR
          pour les descendants fixes — le panneau se calait alors sur cet
          ancêtre au lieu de la fenêtre. C'est le cas de la barre d'actions de
          visite, qui n'active son fond dépoli (backdrop-filter) qu'une fois la
          page scrollée : le partage s'affichait donc de travers uniquement
          après un scroll (retour utilisateur 2026-08-05). Le portal met le
          panneau hors de toute chaîne d'ancêtres et règle le cas partout. */}
      {open && typeof document !== "undefined" && createPortal(
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" role="dialog">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <div className="relative w-full max-w-md bg-[var(--bg-base)] border border-[var(--border-default)] rounded-2xl shadow-2xl max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-subtle)] sticky top-0 bg-[var(--bg-base)]">
              <span className="text-sm font-medium text-[var(--text-primary)]">Partage</span>
              <button onClick={() => setOpen(false)} className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"><X size={18} /></button>
            </div>

            <div className="p-4 space-y-5">
              {error && (
                <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  <AlertCircle size={14} className="shrink-0 mt-px" />
                  <span className="flex-1">{error}</span>
                  <button onClick={() => setError(null)} aria-label="Fermer" className="text-red-300/70 hover:text-red-200"><X size={13} /></button>
                </div>
              )}

              {!canManage ? (
                <div className="space-y-3">
                  <p className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
                    <Lock size={14} className="shrink-0" /> Seul le propriétaire peut gérer le partage.
                  </p>
                  {publicPrefix && publicToken && (
                    <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
                      <p className="text-[10px] uppercase tracking-widest text-[var(--text-tertiary)]">Lien public</p>
                      <div className="flex items-center gap-2">
                        <input readOnly value={`${typeof window !== "undefined" ? window.location.origin : ""}${publicPrefix}${publicToken}`} className="flex-1 min-w-0 bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] text-[11px] rounded-md px-2 py-1.5 truncate" />
                        <button onClick={copyLink} className={cn("text-[11px] shrink-0", copied === "fail" ? "text-red-400" : "text-[var(--accent,#a78bfa)]")}>
                          {copied === "ok" ? "Copié ✓" : copied === "fail" ? "Copie impossible" : "Copier"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (<>
              {/* Visibilité */}
              <div className="space-y-1.5">
                {VIS.map((v) => {
                  const active = visibility === v.key;
                  return (
                    <button
                      key={v.key}
                      onClick={() => changeVisibility(v.key)}
                      disabled={loading}
                      className={cn(
                        "w-full flex items-center gap-3 px-3 py-2.5 rounded-lg border text-left transition-colors",
                        active ? "border-[var(--border-default)] bg-[var(--bg-elevated)]" : "border-[var(--border-subtle)] hover:bg-[var(--bg-surface)]",
                      )}
                    >
                      <v.icon size={16} className="text-[var(--text-secondary)] shrink-0" />
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm text-[var(--text-primary)]">{v.label}</span>
                        <span className="block text-[11px] text-[var(--text-tertiary)]">{v.hint}</span>
                      </span>
                      {active && <Check size={16} className="text-[var(--accent,#a78bfa)]" />}
                    </button>
                  );
                })}
              </div>

              {/* Accès nominatifs */}
              <div className="space-y-2">
                <p className="text-[10px] uppercase tracking-widest text-[var(--text-tertiary)]">Personnes</p>
                {grants.map((g) => (
                  <div key={g.user.id} className="flex items-center gap-2.5">
                    <UserAvatar name={g.user.name} username={g.user.username} image={g.user.image} size={32} />
                    <span className="flex-1 min-w-0 text-sm text-[var(--text-primary)] truncate">{g.user.name || `@${g.user.username}`}</span>
                    {allowEditor ? (
                      <select
                        value={g.role}
                        disabled={busy === g.user.id}
                        onChange={(e) => addGrant(g.user.id, e.target.value as Role)}
                        className="text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-md px-1.5 py-1 text-[var(--text-secondary)]"
                      >
                        <option value="VIEWER">Lecteur</option>
                        <option value="EDITOR">Éditeur</option>
                      </select>
                    ) : (
                      <span className="text-[11px] text-[var(--text-tertiary)]">Lecteur</span>
                    )}
                    <button onClick={() => removeGrant(g.user.id)} disabled={busy === g.user.id} className="text-[var(--text-tertiary)] hover:text-red-400"><X size={15} /></button>
                  </div>
                ))}

                {/* Ajouter quelqu'un */}
                <div className="relative mt-1">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
                  <input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Ajouter une personne…"
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-default)] text-[var(--text-primary)] text-sm rounded-md pl-8 pr-3 py-2 focus:outline-none placeholder:text-[var(--text-tertiary)]"
                  />
                </div>
                {results.filter((m) => !grantedIds.has(m.id)).map((m) => (
                  <div key={m.id} className="flex items-center gap-2.5 px-1 py-1.5">
                    <UserAvatar name={m.name} username={m.username} image={m.image} size={30} />
                    <span className="flex-1 min-w-0 text-sm text-[var(--text-primary)] truncate">{m.name || `@${m.username}`}</span>
                    <button onClick={() => sendResource(m.id)} disabled={busy === m.id} className="text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
                      {sentTo === m.id ? "Envoyé ✓" : "Envoyer"}
                    </button>
                    <button onClick={() => { addGrant(m.id, "VIEWER"); setQ(""); setResults([]); }} disabled={busy === m.id} className="text-[11px] text-[var(--accent,#a78bfa)]">
                      Ajouter
                    </button>
                  </div>
                ))}
              </div>

              {/* Lien public (token) — planches & visites uniquement */}
              {publicPrefix && (
                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
                  <p className="text-[10px] uppercase tracking-widest text-[var(--text-tertiary)]">Lien public</p>
                  {publicToken ? (
                    <div className="flex items-center gap-2">
                      <input readOnly value={`${typeof window !== "undefined" ? window.location.origin : ""}${publicPrefix}${publicToken}`} className="flex-1 min-w-0 bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] text-[11px] rounded-md px-2 py-1.5 truncate" />
                      <button onClick={copyLink} className={cn("text-[11px] shrink-0", copied === "fail" ? "text-red-400" : "text-[var(--accent,#a78bfa)]")}>
                        {copied === "ok" ? "Copié ✓" : copied === "fail" ? "Copie impossible" : "Copier"}
                      </button>
                      <button onClick={() => togglePublicLink(false)} className="text-[11px] text-[var(--text-tertiary)] hover:text-red-400 shrink-0">Révoquer</button>
                    </div>
                  ) : (
                    <button onClick={() => togglePublicLink(true)} className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                      <Link2 size={13} /> Créer un lien public (sans compte)
                    </button>
                  )}

                  {/* Commentaires d'invités — planches uniquement */}
                  {allowComments !== null && (
                    <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={allowComments}
                        onChange={(e) => toggleComments(e.target.checked)}
                        className="mt-0.5 accent-[var(--accent,#a78bfa)] shrink-0"
                      />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 text-xs text-[var(--text-primary)]">
                          <MessageSquare size={12} /> Autoriser les commentaires
                        </span>
                        <span className="block text-[11px] text-[var(--text-tertiary)] mt-0.5">
                          Toute personne ayant le lien peut épingler un commentaire sur la planche, en indiquant son nom. Tu les retrouves dans l&apos;éditeur.
                        </span>
                      </span>
                    </label>
                  )}
                </div>
              )}
              </>)}
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
