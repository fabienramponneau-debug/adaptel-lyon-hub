/**
 * Périmètre d'analyse des chiffres CRM, unique pour tous les écrans.
 *
 * Chaque ligne (planning, réalisé, N−1) appartient à un portefeuille :
 * - l'Agence si l'établissement est rattaché à l'Agence (is_agency) ;
 * - sinon le commercial de la ligne.
 *
 * - « agence » : toute l'agence (toutes les lignes) ;
 * - « commerciaux » : les portefeuilles commerciaux, hors portefeuille Agence ;
 * - « commercial » : le portefeuille d'un commercial, hors portefeuille Agence.
 */
export type Perimetre =
  | { type: "agence" }
  | { type: "commerciaux" }
  | { type: "commercial"; userId: string };

export interface LignePortefeuille {
  user_id: string | null;
  establishment?: { is_agency: boolean | null } | null;
}

export const estAgence = (ligne: LignePortefeuille) => ligne.establishment?.is_agency === true;

export function dansPerimetre(perimetre: Perimetre, ligne: LignePortefeuille) {
  if (perimetre.type === "agence") return true;
  if (estAgence(ligne)) return false;
  return perimetre.type === "commerciaux" || ligne.user_id === perimetre.userId;
}

/** Vue Agence : l'objectif est le budget Agence saisi dans l'App, pas la somme des objectifs commerciaux. */
export const objectifApplicable = (perimetre: Perimetre) => perimetre.type !== "agence";

type LigneBudget = { period_code: string; objectif_ca: number | null; objectif_marge: number | null };
type RequeteBudget = {
  select: (colonnes: string) => RequeteBudget;
  gte: (colonne: string, valeur: string) => RequeteBudget;
  lte: (colonne: string, valeur: string) => RequeteBudget;
  order: (colonne: string) => PromiseLike<{ data: LigneBudget[] | null; error: { message: string } | null }>;
};

/** Budget Agence (objectifs_financiers_agence), lu entre deux mois inclus. Vide si indisponible. */
export async function lireBudgetAgence(client: unknown, debut: string, fin: string): Promise<LigneBudget[]> {
  const { data, error } = await (client as { from: (table: string) => RequeteBudget }).from("objectifs_financiers_agence")
    .select("period_code, objectif_ca, objectif_marge").gte("period_code", debut).lte("period_code", fin).order("period_code");
  if (error) {
    console.warn("Budget Agence indisponible", error.message);
    return [];
  }
  return data ?? [];
}

export const libellePerimetre = (perimetre: Perimetre, nomCommercial = "") =>
  perimetre.type === "agence" ? "Agence · toute l’activité"
    : perimetre.type === "commerciaux" ? "Tous les commerciaux · hors portefeuille Agence"
    : `${nomCommercial} · hors portefeuille Agence`;
