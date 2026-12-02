# Contrat Cursor — CRM V1 alignement financier

Reference : plan agence au commit `fa336c7`. Ce document decrit le code CRM prepare sur `codex/unify-commercial-assignment`. Aucun changement n'a ete effectue dans le depot App Agence et rien n'est deploye.

## Contrat attendu de `list_monthly_actuals`

Chaque ligne confirmee doit fournir sans ambiguite :

```json
{
  "agencyClientId": "uuid",
  "periodCode": "2026-10",
  "revenue": 1234.56,
  "marginBeforeCet": 321.00,
  "marginAfterCet": 300.00,
  "hoursBilled": 42.50,
  "hoursPaid": 40.00,
  "confirmedAt": "2026-11-05T10:00:00Z",
  "source": "agence"
}
```

Le CRM refuse tout le lot si une ligne ne contient pas les deux marges ou les heures facturees. L'ancien champ `margin` n'est volontairement pas utilise : cote agence il represente l'apres-CET et ne doit jamais alimenter `performances_clients.marge`.

Les réels détaillés restent limités aux UUID déjà rapprochés, par lots de 500.

### Couverture ERP globale

Sur le premier lot d’une synchronisation globale, le CRM ajoute `includeErpCoverage: true` à `list_monthly_actuals`. L’App Agence renvoie le champ optionnel `erpMonths` à côté de `actuals`, dans la même réponse. Si aucun client n’est rapproché, cette demande peut contenir `agencyClientIds: []`. Elle doit alors renvoyer `actuals: []` et la couverture globale.

Chaque élément de `erpMonths` contient `periodCode` (AAAA-MM), `revenue`, `marginBeforeCet`, `marginAfterCet` et `hoursBilled` (nombres JSON), `confirmedAgencyClientIds` (UUID uniques) et `unmatchedErpRows` (entier positif ou nul). Fournir un seul élément par mois ERP confirmé dans la période, même si le total est nul. Omettre les mois sans données confirmées.

Les quatre montants proviennent des totaux ERP agence de référence et incluent les lignes non rattachées. La liste d’UUID couvre tous les clients reconnus dont le réel mensuel est confirmé, indépendamment du lot demandé. `unmatchedErpRows` couvre les lignes ERP confirmées dépourvues de client agence, y compris les lignes internes. Le bilan compte un réel par couple client reconnu et mois, puis ajoute les lignes ERP non rattachées. Chaque réel transmis doit appartenir à cette liste pour son mois. Le contrat de `actuals` reste identique.

Si une version agence antérieure omet `erpMonths`, l’import des réels détaillés reste compatible et le CRM signale l’absence de couverture globale. Recette commune requise avec la réponse étendue avant validation de la publication.

## Recherche de clients agence

Operation entrante attendue :

```json
{ "operation": "search_agency_clients", "requestId": "uuid", "q": "nom ou matricule" }
```

Reponse :

```json
{
  "clients": [{
    "agencyClientId": "uuid",
    "erpClientCode": "3100462",
    "nom": "Client",
    "ville": "Lyon",
    "siret": "...",
    "actif": true,
    "lastMissionDate": null,
    "planningDataSince": "2026-08-01"
  }]
}
```

Maximum 20 resultats. Le CRM fait confirmer le choix, relit le client par son matricule avant la liaison, controle les doublons et ne cree rien dans l'app agence.

## Operations du pont agence vers CRM

### Redéclenchement d’un ancien client

Le CRM refuse un nouvel apport si ses données montrent du CA ou une estimation issue du planning dans les douze derniers mois. Une absence de données CRM ne certifie pas l’absence d’activité. La direction vérifie le CA et les planifications directement dans l’App Agence et consigne la période et la source dans la fiche CRM. Aucune évolution Agence n’est nécessaire pour cette validation manuelle.

Une future validation automatique nécessiterait, pour le client rapproché, une preuve de couverture exhaustive sur les douze mois pour le CA ERP et les missions planifiées, ainsi que l’indication d’activité sur chacun des deux volets. Une estimation de CA à zéro ou une date de dernière mission seule ne fournit pas cette preuve.

- `set_crm_objectives` accepte `marginReference: "avant_cet" | "apres_cet"`.
- `get_commission_rules` retourne les versions du bareme.
- `set_commission_rules` recoit `effectiveFrom` et exactement trois paliers avec des taux decimaux. Exemple : `{ "monthFrom": 1, "monthTo": 12, "baseRate": 0.05, "bonusRate": 0.02 }`.
- `get_crm_annual_report` renvoie aussi `actualMarginBeforeCet`, `actualMarginAfterCet` et `hoursBilled`. `actualMargin` suit la reference de l'objectif. `commission` est le snapshot CRM, jamais un recalcul agence.

## Ordre de recette commune

1. Cursor livre les champs explicites de `list_monthly_actuals` et `search_agency_clients`.
2. Appliquer la migration CRM en transaction annulee, puis verifier le comptage avant/apres des lignes confirmees et des snapshots de prime.
3. Deployer les deux fonctions CRM sans activer la planification.
4. Tester un mois brouillon, un mois confirme, une relecture identique et une nouvelle confirmation plus recente.
5. Tester un transfert de portefeuille : le reel suit l'attribution du mois et la prime reste au beneficiaire historique.
6. Tester la recherche et la liaison sans changement de statut, d'attribution ou de beneficiaire.
7. Configurer le secret de planification et activer l'appel quotidien seulement apres validation commune.
