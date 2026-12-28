import { useCallback, useEffect, useState } from "react";
import { BellRing, CheckCircle2, FileSignature, MailOpen, Send } from "lucide-react";
import { Card, CardContent } from "./ui/card";
import { EmptyState, TEINTES, type Ton } from "@/components/premium";
import { fetchConventions, type ConventionStatus, type ConventionSuivi } from "@/lib/conventions";

const ETATS: Record<ConventionStatus, { label: string; ton: Ton }> = {
  envoyee: { label: "Envoyée", ton: "bleu" },
  ouverte: { label: "Ouverte", ton: "violet" },
  en_cours: { label: "En cours", ton: "violet" },
  signee: { label: "Signée", ton: "vert" },
  expiree: { label: "Lien expiré", ton: "gris" },
};
const jour = (value: string) => new Date(value).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Paris" });

/** Charge le suivi ; `establishmentId` pour une seule fiche. */
export function useConventions(establishmentId?: string | null, actif = true) {
  const [items, setItems] = useState<ConventionSuivi[]>([]);
  const [loading, setLoading] = useState(actif);
  const [error, setError] = useState<string | null>(null);
  const [essai, setEssai] = useState(0);
  useEffect(() => {
    if (!actif) return;
    let annule = false;
    setLoading(true);
    setError(null);
    setItems([]);
    fetchConventions(establishmentId ?? undefined)
      .then((data) => { if (!annule) setItems(data); })
      .catch((cause) => { if (!annule) setError(cause instanceof Error ? cause.message : "Suivi des conventions indisponible."); })
      .finally(() => { if (!annule) setLoading(false); });
    return () => { annule = true; };
  }, [establishmentId, actif, essai]);
  return { items, loading, error, recharger: useCallback(() => setEssai((n) => n + 1), []) };
}

function Badge({ ton, children }: { ton: Ton; children: string }) {
  return <span className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ background: TEINTES[ton].fond, color: TEINTES[ton].texte }}>{children}</span>;
}

/** Envoyée le…, ouverte le…, relancée le…, signée le… : uniquement ce qui a eu lieu. */
function Dates({ item }: { item: ConventionSuivi }) {
  const etapes = [
    item.sentAt && { icone: <Send />, texte: `Envoyée le ${jour(item.sentAt)}` },
    item.openedAt && { icone: <MailOpen />, texte: `Ouverte le ${jour(item.openedAt)}` },
    item.lastReminderAt && { icone: <BellRing />, texte: `Relancée le ${jour(item.lastReminderAt)}${item.reminders > 1 ? ` (${item.reminders} relances)` : ""}` },
    item.signedAt && { icone: <CheckCircle2 />, texte: `Signée le ${jour(item.signedAt)}` },
  ].filter(Boolean) as { icone: JSX.Element; texte: string }[];
  return (
    <span className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-slate-600">
      {etapes.map((x) => <span key={x.texte} className="inline-flex items-center gap-1.5 [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-slate-400">{x.icone}{x.texte}</span>)}
    </span>
  );
}

function Erreur({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600">
      <span>{message}</span>
      <button type="button" onClick={onRetry} className="h-8 rounded-md border border-slate-300 bg-white px-3 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">Réessayer</button>
    </div>
  );
}

/** Fiche établissement : rien ne s'affiche tant qu'aucune convention n'a été envoyée. */
export function ConventionsFiche({ establishmentId }: { establishmentId: string }) {
  const { items, loading, error, recharger } = useConventions(establishmentId);
  if (loading || (!error && items.length === 0)) return null;
  return (
    <Card className="rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <CardContent className="space-y-4 p-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#840404] shadow-sm"><FileSignature className="h-5 w-5 text-white" /></div>
          <h3 className="text-lg font-semibold text-slate-900">Conventions</h3>
        </div>
        {error ? <Erreur message={error} onRetry={recharger} /> : (
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.dossierId} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-bold text-slate-800">{item.reference}</span>
                  <Badge ton={ETATS[item.status].ton}>{ETATS[item.status].label}</Badge>
                  {item.toFollowUp ? <Badge ton="orange">À relancer</Badge> : null}
                </span>
                <Dates item={item} />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** Prospection : toutes les conventions envoyées, à relancer en premier. */
export function ConventionsListe({ items, loading, error, onRetry, onOpen }: {
  items: ConventionSuivi[]; loading: boolean; error: string | null; onRetry: () => void; onOpen: (establishmentId: string) => void;
}) {
  if (loading) return <p className="py-6 text-center text-sm text-slate-500">Chargement des conventions…</p>;
  if (error) return <Erreur message={error} onRetry={onRetry} />;
  if (items.length === 0) return <EmptyState icon={<FileSignature />} text="Aucune convention envoyée pour le moment" />;
  return (
    <div className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
      {items.map((item) => (
        <button type="button" key={item.dossierId} onClick={() => onOpen(item.establishmentId)}
          className="flex w-full flex-col gap-1.5 rounded-xl border border-slate-100 bg-white p-3 text-left transition hover:border-slate-200 hover:shadow-[0_6px_16px_-10px_rgba(15,23,42,0.25)]">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-bold text-slate-800">{item.establishmentName}</span>
            <Badge ton={ETATS[item.status].ton}>{ETATS[item.status].label}</Badge>
            {item.toFollowUp ? <Badge ton="orange">À relancer</Badge> : null}
          </span>
          <Dates item={item} />
        </button>
      ))}
    </div>
  );
}
