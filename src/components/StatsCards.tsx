// components/StatsCards.tsx
import { Building2, Target, Users, UserMinus } from "lucide-react";
import { KpiCard } from "@/components/premium";

interface StatsCardsProps {
  establishments: { statut: string; actif: boolean }[];
}

/** Indicateurs du portefeuille affiché (calculés sur la liste filtrée, aucune valeur fictive). */
const StatsCards = ({ establishments = [] }: StatsCardsProps) => {
  const count = (statut: string, actifSeulement = false) =>
    establishments.filter((e) => e.statut === statut && (!actifSeulement || e.actif)).length.toLocaleString("fr-FR");
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard label="Établissements" value={establishments.length.toLocaleString("fr-FR")} sublabel="dans la sélection affichée" icon={<Building2 />} tone="ardoise" />
      <KpiCard label="Prospects" value={count("prospect")} sublabel="à travailler" icon={<Target />} tone="bleu" />
      <KpiCard label="Clients actifs" value={count("client", true)} sublabel="clients en activité" icon={<Users />} tone="vert" />
      <KpiCard label="Anciens clients" value={count("ancien_client")} sublabel="potentiel de réactivation" icon={<UserMinus />} tone="gris" />
    </div>
  );
};

export default StatsCards;
