import { Building2, Users, UserMinus } from "lucide-react";
import { KpiCard } from "@/components/premium";

interface DashboardStatsProps {
  prospects: number;
  clients: number;
  anciensClients: number;
}

/** Trois indicateurs du portefeuille, même style que les cartes du mois en cours. */
export const DashboardStats = ({ prospects, clients, anciensClients }: DashboardStatsProps) => (
  <section className="space-y-3" aria-label="Portefeuille">
    <h2 className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-slate-400">Portefeuille</h2>
    <div className="grid gap-4 md:grid-cols-3">
      <KpiCard label="Prospects suivis" value={prospects.toLocaleString("fr-FR")} sublabel="prospects actifs du portefeuille" icon={<Building2 />} tone="bleu" />
      <KpiCard label="Clients déclenchés" value={clients.toLocaleString("fr-FR")} sublabel="clients réellement apportés" icon={<Users />} tone="vert" />
      <KpiCard label="Anciens clients" value={anciensClients.toLocaleString("fr-FR")} sublabel="potentiel de réactivation" icon={<UserMinus />} tone="gris" />
    </div>
  </section>
);
