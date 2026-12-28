import { supabase } from "@/integrations/supabase/client";
import { readEdgeFailure } from "@/lib/edge-failure";

export type ConventionStatus = "envoyee" | "ouverte" | "en_cours" | "signee" | "expiree";
export interface ConventionSuivi {
  dossierId: string;
  reference: string;
  clientName: string;
  establishmentId: string;
  establishmentName: string;
  commercialId: string | null;
  status: ConventionStatus;
  sentAt: string | null;
  openedAt: string | null;
  signedAt: string | null;
  lastReminderAt: string | null;
  reminders: number;
  toFollowUp: boolean;
}

/** Conventions envoyées depuis l'App Agence, limitées par le serveur aux fiches visibles de l'utilisateur. */
export async function fetchConventions(establishmentId?: string): Promise<ConventionSuivi[]> {
  const { data, error } = await supabase.functions.invoke("sync-agency-actuals", {
    body: { operation: "list_conventions", ...(establishmentId ? { establishmentId } : {}) },
  });
  if (error || data?.error) throw new Error((await readEdgeFailure(error, "Suivi des conventions indisponible.", data)).message);
  return sortConventions(Array.isArray(data?.conventions) ? data.conventions : []);
}

/** À relancer d'abord, puis en attente, puis le reste ; du plus récent au plus ancien. */
export function sortConventions(items: ConventionSuivi[]) {
  const rank = (item: ConventionSuivi) => (item.toFollowUp ? 0 : ["envoyee", "ouverte", "en_cours"].includes(item.status) ? 1 : 2);
  const date = (item: ConventionSuivi) => item.signedAt ?? item.sentAt ?? "";
  return [...items].sort((a, b) => rank(a) - rank(b) || date(b).localeCompare(date(a)));
}
