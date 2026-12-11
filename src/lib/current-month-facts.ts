import { endOfMonth, format, startOfMonth } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { readPortfolioPages } from "@/lib/portfolio";
import { planningLabel } from "@/lib/reporting-finance";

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

export async function loadCommercialMonthFacts(userId: string): Promise<CommercialMonthFacts> {
  const period = format(new Date(), "yyyy-MM");
  const monthStart = format(startOfMonth(new Date()), "yyyy-MM-dd");
  const monthEnd = format(endOfMonth(new Date()), "yyyy-MM-dd");
  const [objectives, planning, actuals, actionCount] = await Promise.all([
    readPortfolioPages<{ objectif_ca: number | null }>((from, to) =>
      supabase.from("objectifs_financiers").select("objectif_ca").eq("user_id", userId).eq("period_code", period).order("id").range(from, to)),
    readPortfolioPages<{ chiffre_affaires_estime_planning: number | null }>((from, to) =>
      supabase.from("previsions_clients").select("chiffre_affaires_estime_planning").eq("user_id", userId).eq("period_code", period).not("planning_synced_at", "is", null).order("id").range(from, to)),
    readPortfolioPages<{ chiffre_affaires: number | null }>((from, to) =>
      supabase.from("performances_clients").select("chiffre_affaires").eq("user_id", userId).eq("period_code", period).eq("statut_cloture", "confirme").order("id").range(from, to)),
    supabase.from("actions").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("statut_action", "effectue").gte("date_action", monthStart).lte("date_action", monthEnd),
  ]);
  let actionTarget: number | null = null;
  let actionsReady = true;
  try {
    const targets = await readPortfolioPages<{ objectif: number | null }>((from, to) => {
      type Loose = {
        select: (columns: string) => Loose;
        eq: (column: string, value: string) => Loose;
        order: (column: string) => { range: (from: number, to: number) => PromiseLike<{ data: { objectif: number | null }[] | null; error: { message: string } | null }> };
      };
      return (supabase as unknown as { from: (table: string) => Loose }).from("objectifs_actions")
        .select("objectif").eq("user_id", userId).eq("period_code", period).eq("period_type", "mois").order("id").range(from, to);
    });
    actionTarget = targets.length > 0 ? targets.reduce((total, row) => total + Number(row.objectif ?? 0), 0) : null;
  } catch (error) {
    console.error("Impossible de charger les objectifs d'actions", error);
    actionsReady = false;
  }
  const objectiveSum = objectives.reduce((total, row) => total + Number(row.objectif_ca ?? 0), 0);
  const planningSum = planning.reduce((total, row) => total + Number(row.chiffre_affaires_estime_planning ?? 0), 0);
  return {
    objective: objectives.length > 0 ? euros(objectiveSum) : "Pas d'objectif",
    planning: planningLabel(planning.length > 0 ? planningSum : null, euros),
    actual: actuals.length > 0 ? euros(actuals.reduce((total, row) => total + Number(row.chiffre_affaires ?? 0), 0)) : "Non clôturé",
    closed: actuals.length > 0,
    actionTarget,
    actionsReady,
    actionsDone: actionCount.error ? "error" : actionCount.count ?? 0,
  };
}
