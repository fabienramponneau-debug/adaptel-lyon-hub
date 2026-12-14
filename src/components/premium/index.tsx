/**
 * Kit visuel premium du CRM, aligné sur l'App agence (même suite logicielle) :
 * - fond #F7F9FC, panneaux blancs arrondis 16px, en-têtes de section sombres (#1F2937) ;
 * - cartes indicateurs en dégradé avec grande icône estompée (MetricCard de l'App) ;
 * - bandeau de période ‹ libellé › + Aujourd'hui (BandeauPeriode de l'App) ;
 * - sélecteur segmenté sombre (Segments de l'App).
 * La couleur de marque reste réservée aux petites touches.
 */
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export type Ton = "ardoise" | "marque" | "bleu" | "vert" | "orange" | "violet" | "gris";

/** Dégradés repris de l'App (statuts Planning), assez soutenus pour un texte blanc lisible. */
const DEGRADES: Record<Ton, { de: string; a: string; ombre: string }> = {
  ardoise: { de: "#334155", a: "#1F2937", ombre: "rgba(31,41,55,0.28)" },
  marque: { de: "#A3262B", a: "#840404", ombre: "rgba(132,4,4,0.28)" },
  bleu: { de: "#4F9FD8", a: "#2C6E99", ombre: "rgba(44,110,153,0.30)" },
  vert: { de: "#4FB57A", a: "#2E7D52", ombre: "rgba(46,125,82,0.30)" },
  orange: { de: "#F0A24B", a: "#C4731E", ombre: "rgba(196,115,30,0.30)" },
  violet: { de: "#8B7FD6", a: "#5B4DB0", ombre: "rgba(91,77,176,0.30)" },
  gris: { de: "#94A3B8", a: "#64748B", ombre: "rgba(100,116,139,0.28)" },
};

/** Teintes claires pour pastilles d'icône et puces. */
export const TEINTES: Record<Ton, { fond: string; texte: string }> = {
  ardoise: { fond: "#E8EDF2", texte: "#1F2937" },
  marque: { fond: "#F6E7E7", texte: "#840404" },
  bleu: { fond: "#E4F1FA", texte: "#2C6E99" },
  vert: { fond: "#E3F4EA", texte: "#2E7D52" },
  orange: { fond: "#FDF0E1", texte: "#B4641A" },
  violet: { fond: "#ECEAFA", texte: "#5B4DB0" },
  gris: { fond: "#EEF2F6", texte: "#64748B" },
};

/** En-tête de page : pastille icône sombre, titre fort, sous-titre discret, actions à droite. */
export function PageHeader({ icon, title, subtitle, actions }: { icon: ReactNode; title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3.5">
        <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#1F2937] text-white shadow-[0_6px_16px_-8px_rgba(31,41,55,0.6)] [&_svg]:h-5 [&_svg]:w-5">
          {icon}
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-[22px] font-black leading-tight tracking-tight text-slate-800">{title}</h1>
          {subtitle ? <p className="mt-0.5 text-[13px] font-medium text-slate-500">{subtitle}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

/** Carte indicateur premium (même esprit que MetricCard de l'App). */
export function KpiCard({ label, value, sublabel, icon, tone = "ardoise", className }: {
  label: string; value: ReactNode; sublabel?: ReactNode; icon: ReactNode; tone?: Ton; className?: string;
}) {
  const d = DEGRADES[tone];
  return (
    <div
      className={cn("relative min-h-[108px] overflow-hidden rounded-2xl px-5 py-4 text-white", className)}
      style={{ background: `linear-gradient(135deg, ${d.de} 0%, ${d.a} 100%)`, boxShadow: `0 10px 24px -12px ${d.ombre}` }}
    >
      <span aria-hidden className="pointer-events-none absolute -bottom-3 -right-2 text-white opacity-[0.16] [&_svg]:h-[78px] [&_svg]:w-[78px]">{icon}</span>
      <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-px bg-white/25" />
      <div className="relative flex h-full flex-col justify-between gap-3">
        <span className="text-[10.5px] font-extrabold uppercase tracking-[0.1em] text-white/80">{label}</span>
        <div className="flex flex-col gap-1">
          <span className="text-[28px] font-black leading-none tracking-[-0.03em] tabular-nums">{value}</span>
          {sublabel ? <span className="text-[11.5px] font-semibold text-white/75">{sublabel}</span> : null}
        </div>
      </div>
    </div>
  );
}

/** Indicateur compact (pastille icône teintée + valeur + libellé), sans cadre. */
export function StatTile({ icon, value, label, tone = "ardoise" }: { icon: ReactNode; value: ReactNode; label: string; tone?: Ton }) {
  const t = TEINTES[tone];
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span aria-hidden className="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-xl [&_svg]:h-[18px] [&_svg]:w-[18px]" style={{ background: t.fond, color: t.texte }}>{icon}</span>
      <span className="flex min-w-0 flex-col gap-[3px]">
        <span className="text-[22px] font-black leading-none tracking-[-0.03em] text-slate-800 tabular-nums">{value}</span>
        <span className="whitespace-nowrap text-[11.5px] font-semibold text-slate-400">{label}</span>
      </span>
    </div>
  );
}

/** Panneau de section : en-tête sombre (comme DashboardSectionPanel de l'App), corps blanc aéré. */
export function SectionPanel({ icon, title, subtitle, actions, children, className, bodyClassName, light = false }: {
  icon: ReactNode; title: string; subtitle?: string; actions?: ReactNode; children: ReactNode;
  className?: string; bodyClassName?: string;
  /** En-tête clair, pour les sous-blocs placés dans un panneau. */
  light?: boolean;
}) {
  return (
    <section className={cn("flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05),0_10px_24px_-16px_rgba(15,23,42,0.16)]", className)}>
      <div className={cn("flex shrink-0 flex-wrap items-center gap-3 px-4 py-3", light ? "border-b border-slate-100 bg-[#F8FAFC]" : "bg-[#1F2937]")}>
        <span aria-hidden className={cn(
          "grid h-[38px] w-[38px] shrink-0 place-items-center rounded-xl [&_svg]:h-[18px] [&_svg]:w-[18px]",
          light ? "bg-[#E8EDF2] text-slate-700" : "border border-white/20 bg-white/[0.14] text-white",
        )}>{icon}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className={cn("text-[14.5px] font-black leading-tight tracking-[-0.01em]", light ? "text-slate-800" : "text-white")}>{title}</h2>
          {subtitle ? <p className={cn("text-[12px] font-medium", light ? "text-slate-500" : "text-white/60")}>{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className={cn("flex flex-1 flex-col gap-3 p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

/** Navigation de période ‹ libellé › + Aujourd'hui. `dark` pour l'utiliser dans un en-tête sombre. */
export function PeriodNav({ label, detail, onPrevious, onNext, onToday, isCurrent, dark = false, previousLabel = "Période précédente", nextLabel = "Période suivante" }: {
  label: string; detail?: string; onPrevious: () => void; onNext: () => void; onToday?: () => void; isCurrent?: boolean; dark?: boolean;
  previousLabel?: string; nextLabel?: string;
}) {
  const fleche = dark
    ? "grid h-8 w-8 place-items-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20"
    : "grid h-9 w-9 place-items-center rounded-[10px] border border-slate-200 bg-[#E8EDF2] text-slate-600 hover:bg-slate-200";
  return (
    <div className="flex items-center gap-2.5">
      <button type="button" aria-label={previousLabel} title={previousLabel} onClick={onPrevious} className={fleche}><ChevronLeft className="h-4 w-4" /></button>
      <div className="flex min-w-[130px] flex-col items-center">
        <span className={cn("whitespace-nowrap text-[14px] font-black tracking-[-0.01em]", dark ? "text-white" : "text-slate-800")}>{label}</span>
        {detail ? <span className={cn("whitespace-nowrap text-[11px] font-semibold", dark ? "text-white/60" : "text-slate-400")}>{detail}</span> : null}
      </div>
      <button type="button" aria-label={nextLabel} title={nextLabel} onClick={onNext} className={fleche}><ChevronRight className="h-4 w-4" /></button>
      {onToday ? (
        <button type="button" onClick={onToday} disabled={isCurrent} className={cn(
          "whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-extrabold transition disabled:cursor-default disabled:opacity-50",
          dark ? "bg-white/15 text-white hover:bg-white/25" : "bg-[#E8EDF2] text-[#1F2937] hover:bg-slate-200",
        )}>Aujourd’hui</button>
      ) : null}
    </div>
  );
}

/** Puce de comptage (dans un en-tête de section). */
export function CountPill({ children, tone = "ardoise", dark = false }: { children: ReactNode; tone?: Ton; dark?: boolean }) {
  const t = TEINTES[tone];
  return (
    <span className={cn("inline-flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-[11.5px] font-extrabold tabular-nums", dark && "bg-white/15 text-white")}
      style={dark ? undefined : { background: t.fond, color: t.texte }}>{children}</span>
  );
}

/** État vide sobre : icône dans une pastille, phrase courte, action optionnelle. */
export function EmptyState({ icon, text, action }: { icon: ReactNode; text: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2.5 py-8 text-center">
      <span aria-hidden className="grid h-11 w-11 place-items-center rounded-2xl bg-[#EEF2F6] text-slate-400 [&_svg]:h-5 [&_svg]:w-5">{icon}</span>
      <p className="text-[13px] font-semibold text-slate-400">{text}</p>
      {action}
    </div>
  );
}

/** Carte de filtres (bandeau blanc), comme les barres de filtres de l'App. */
export function FilterBar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-end gap-x-4 gap-y-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]", className)}>
      {children}
    </div>
  );
}

/** Couleur unique par type d'action, partagée par tous les écrans (tableau de bord, prospection…). */
export const ACTION_TONS: Record<string, Ton> = { phoning: "bleu", mailing: "violet", visite: "vert", rdv: "orange" };
