import { endOfMonth, format, startOfMonth } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { readPortfolioPages } from "@/lib/portfolio";
import { planningLabel } from "@/lib/reporting-finance";
import { dansPerimetre, lireBudgetAgence, objectifApplicable, type LignePortefeuille, type Perimetre } from "@/lib/perimetre";

const euros = (value: number) => value.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });

export type CommercialMonthFacts = {
  objective: string;
  planning: string;
  actual: string;
  closed: boolean;
  actionTarget: number | null;
  actionsReady: boolean;
  actionsDone: number | "error";
};

export async function loadCommercialMonthFacts(cible: string | Perimetre): Promise<CommercialMonthFacts> {
  const perimetre: Perimetre = typeof cible === "string" ? { type: "commercial", userId: cible } : cible;
  const userId = perimetre.type === "commercial" ? perimetre.userId : null;
  const period = format(new Date(), "yyyy-MM");
  const monthStart = format(startOfMonth(new Date()), "yyyy-MM-dd");
  const monthEnd = format(endOfMonth(new Date()), "yyyy-MM-dd");
  type Ligne = LignePortefeuille & { montant: number | null };
  const lignes = (table: "previsions_clients" | "performances_clients", colonne: string) =>
    readPortfolioPages<Ligne>((from, to) => {
      type Requete = {
        select: (colonnes: string) => Requete; eq: (colonne: string, valeur: string) => Requete; not: (colonne: string, operateur: "is", valeur: null) => Requete;
        order: (colonne: string) => { range: (from: number, to: number) => PromiseLike<{ data: Ligne[] | null; error: { message: string } | null }> };
      };
      let query = (supabase as unknown as { from: (nom: string) => Requete }).from(table)
        .select(`user_id, montant:${colonne}, establishment:establishments!${table}_etablissement_id_fkey(is_agency)`)
        .eq("period_code", period);
      if (userId) query = query.eq("user_id", userId);
      query = table === "previsions_clients" ? query.not("planning_synced_at", "is", null) : query.eq("statut_cloture", "confirme");
      return query.order("id").range(from, to);
    });
  let actionsQuery = supabase.from("actions").select("id", { count: "exact", head: true }).eq("statut_action", "effectue").gte("date_action", monthStart).lte("date_action", monthEnd);
  if (userId) actionsQuery = actionsQuery.eq("user_id", userId);
  const [objectivesAll, planningAll, actualsAll, actionCount] = await Promise.all([
    readPortfolioPages<{ objectif_ca: number | null }>((from, to) => {
      let query = supabase.from("objectifs_financiers").select("objectif_ca").eq("period_code", period);
      if (userId) query = query.eq("user_id", userId);
      return query.order("id").range(from, to);
    }),
    lignes("previsions_clients", "chiffre_affaires_estime_planning"),
    lignes("performances_clients", "chiffre_affaires"),
    actionsQuery,
  ]);
  const budget = perimetre.type === "agence" ? await lireBudgetAgence(supabase, period, period) : [];
  const objectives = objectifApplicable(perimetre) ? objectivesAll : budget;
  const planning = planningAll.filter((ligne) => dansPerimetre(perimetre, ligne));
  const actuals = actualsAll.filter((ligne) => dansPerimetre(perimetre, ligne));
  let actionTarget: number | null = null;
  let actionsReady = true;
  try {
    const targets = await readPortfolioPages<{ objectif: number | null }>((from, to) => {
      type Loose = {
        select: (columns: string) => Loose;
        eq: (column: string, value: string) => Loose;
        order: (column: string) => { range: (from: number, to: number) => PromiseLike<{ data: { objectif: number | null }[] | null; error: { message: string } | null }> };
      };
      let query = (supabase as unknown as { from: (table: string) => Loose }).from("objectifs_actions")
        .select("objectif").eq("period_code", period).eq("period_type", "mois");
      if (userId) query = query.eq("user_id", userId);
      return query.order("id").range(from, to);
    });
    actionTarget = targets.length > 0 ? targets.reduce((total, row) => total + Number(row.objectif ?? 0), 0) : null;
  } catch (error) {
    console.error("Impossible de charger les objectifs d'actions", error);
    actionsReady = false;
  }
  const objectiveSum = objectives.reduce((total, row) => total + Number(row.objectif_ca ?? 0), 0);
  const planningSum = planning.reduce((total, row) => total + Number(row.montant ?? 0), 0);
  return {
    objective: objectives.length > 0 ? euros(objectiveSum) : perimetre.type === "agence" ? "Budget non saisi" : "Pas d'objectif",
    planning: planningLabel(planning.length > 0 ? planningSum : null, euros),
    actual: actuals.length > 0 ? euros(actuals.reduce((total, row) => total + Number(row.montant ?? 0), 0)) : "Non clôturé",
    closed: actuals.length > 0,
    actionTarget,
    actionsReady,
    actionsDone: actionCount.error ? "error" : actionCount.count ?? 0,
  };
}
