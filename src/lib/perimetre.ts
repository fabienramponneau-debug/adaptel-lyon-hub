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

/** L'objectif de CA est saisi par commercial : il n'existe pas encore d'objectif global Agence. */
export const objectifApplicable = (perimetre: Perimetre) => perimetre.type !== "agence";

export const libellePerimetre = (perimetre: Perimetre, nomCommercial = "") =>
  perimetre.type === "agence" ? "Agence · toute l’activité"
    : perimetre.type === "commerciaux" ? "Tous les commerciaux · hors portefeuille Agence"
    : `${nomCommercial} · hors portefeuille Agence`;
