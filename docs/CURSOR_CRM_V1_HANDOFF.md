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

### Contrôle du planning déjà transmis

Ajouter `list_crm_planning_estimates` à la liste **admin** de `crm-pont`, avec `periodCode` au format AAAA-MM. Conserver le secret serveur et l’enveloppe habituelle `requestId` / `actor`.

La réponse est `{ periodCode, estimates: [{ agencyClientId, nom, chiffre_affaires_estime_planning, planning_synced_at }] }`. Les lignes sont celles réellement synchronisées et toujours rapprochées dans le CRM. Un zéro synchronisé est un montant valide. Quand le client est absent de la réponse, afficher « Pas de planning ». Pour le contrôle d’octobre, joindre cette réponse et les réels ERP d’octobre par `agencyClientId`. L’appel lit les prévisions stockées et ne relance aucun calcul ni envoi.

### Objectifs et décisions de prime

Ajouter ces six opérations à la liste **admin** de `crm-pont`. Les appels au CRM conservent l’enveloppe `operation`, `requestId` et `actor: { agencyUserId, prenom, nom }`, avec l’en-tête serveur `x-adaptel-sync-secret`.

| Opération | Champs en plus de l’enveloppe | Réponse |
|---|---|---|
| `get_crm_agency_objective` | `periodCode` au format AAAA-MM | `{ objective: null \| { periodCode, objectiveRevenue, objectiveMargin, updatedAt } }` |
| `set_crm_agency_objective` | `periodCode, objectiveRevenue, objectiveMargin` | Même format que la lecture |
| `get_crm_action_objectives` | `userId, periodCode` | `{ userId, periodCode, activityObjectives: { visite, phoning, mailing, rdv } }`. Une cible absente vaut `null`. |
| `set_crm_action_objectives` | `userId, periodCode, activityObjectives: { visite, phoning, mailing, rdv }` avec quatre entiers positifs ou nuls | `{ ok: true }` |
| `list_pending_crm_commissions` | `offset` optionnel, 0 par défaut | `{ clients, nextOffset }`, 100 fiches par page. Chaque fiche contient `establishmentId, name, status, commercialId, declarantId, triggeredOn, declaredAt, needsHistoryReview, declarationEvidence`. |
| `review_crm_commission` | `establishmentId, declaredAt` repris de la liste, `decision` égale à `validee` ou `refusee`, `manualEvidence` pour valider un redéclenchement | `{ primeStatus, decidedAt }`. Une déclaration changée ou déjà traitée renvoie 409. |

Le mois et la date de clôture des réels doivent être compatibles avec la date de validation. Une validation tardive conserve la date de déclenchement et ne recrédite aucun mois antérieur. L’objectif agence est indépendant des objectifs individuels. La marge de comparaison pour cet objectif est la marge avant CET.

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

### Portefeuille Agence, création et matricule

Ajouter ces trois opérations à la liste **admin** de `crm-pont`. Le serveur agence renseigne `actor: { agencyUserId, prenom, nom }` depuis la session de l’administrateur actif et transmet le secret habituel. Le navigateur fournit uniquement les champs autorisés ci-dessous. Le nom de l’auteur est obligatoire. Conserver le même `requestId` pour la reprise du même appel.

| Opération | Champs en plus de l’enveloppe |
|---|---|
| `update_crm_erp_code` | `establishmentId, erpClientCode` (chaîne), `agencyClientId` facultatif pour vérifier la liaison existante |
| `create_crm_establishment_from_agency` | `agencyClientId, erpClientCode, nom, statut, activityId, sectorId`, `adresse, codePostal, ville, siret, groupId` (facultatifs), attribution décrite ci-dessous. Pour `statut: "client"`, préciser `conversionKind: "historique" \| "apporte"` et, pour `apporte`, `manualEvidence` (source de la vérification des douze mois dans l’App Agence). |
| `set_crm_commercial` | `establishmentId`, `agencyClientId` facultatif pour vérifier la liaison existante et attribution décrite ci-dessous |

Attribution commerciale : `{ commercialId: "uuid", isAgency: false }`. Portefeuille Agence : `{ commercialId: null, isAgency: true }`. Le statut de création est `prospect`, `client` ou `ancien_client`. Une déclaration d’apport créée par le pont est à valider par la direction. Le portefeuille Agence accepte uniquement la conversion en client historique.

Les trois réponses ont la forme `{ client: { id, nom, statut, erp_client_code, agency_client_id, commercial_id, is_agency, prime_status, activite_id, secteur_id, groupe_id } }`. HTTP 409 indique un conflit (liaison, matricule ou SIRET déjà utilisé), 404 une fiche reliée introuvable et 400 une saisie invalide. La création, la conversion éventuelle et la liaison sont atomiques. L’affectation explicite à Agence retire l’apporteur courant et trace le refus de la déclaration en cours dans l’historique, en préservant les primes déjà confirmées. La correction de matricule modifie uniquement le matricule de la fiche CRM.

`list_linked_clients` ajoute `is_agency` à chaque fiche. `commercial_id: null, is_agency: false` signifie « non attribué ». Les formats de planning et de réels sont inchangés. Le réel conserve l’attribution de la période et les lignes historiques déjà importées.

### Agenda

Le contrat de `list_crm_agenda` est inchangé : `from`, `to` au format AAAA-MM-JJ, `userId` optionnel (`tous` ou UUID CRM) et retour `{ events: [{ id, date, type, statut, etablissement, commercialId, commercialNom }] }`. Le pont lit toutes les pages et trie par date puis identifiant. Aucune pagination supplémentaire côté appelant.

### Recherche, doublons et profil des fiches

`list_linkable_crm_prospects` conserve sa réponse `{ prospects }` et son périmètre des fiches actives sans liaison. Le champ `search` compare chaque mot au nom, à la ville, au matricule ERP et au SIRET, indépendamment de l’ordre, de la casse, des accents et des séparateurs. Résultat par pertinence, 30 fiches maximum.

Ajouter les opérations suivantes à la liste **admin** de `crm-pont`. Conserver le secret serveur et l’enveloppe `requestId` / `actor` habituelle. Le nom de l’auteur est requis pour les mutations. Les lectures ne modifient aucune fiche.

| Opération | Champs en plus de l’enveloppe | Réponse |
|---|---|---|
| `list_crm_duplicates` | Aucun | `{ groups: [{ groupId, clients }] }`. Chaque fiche inclut son identité, la liaison, `statut, commercial_id, commercial_nom, is_agency, actions_count, contacts_count, actuals_count, erp_actuals_count`. |
| `merge_crm_establishments` | `keepId, absorbId, confirmed: true`, après confirmation à l’écran | `{ keptId, absorbedId, archived, agencyLinkTransferred, actionsMoved, contactsMoved, forecastsMoved, historyMoved, forecastHistoryMoved, previousAgencyClientId, previousErpClientCode }`. |
| `list_crm_reference_values` | Aucun | `{ activities, sectors, groups }`, chaque entrée sous la forme `{ id, valeur }`. Les trois listes proviennent du paramétrage CRM. |
| `update_crm_establishment_profile` | `establishmentId, activityId, sectorId, groupId`. `agencyClientId` facultatif pour vérifier la liaison. | `{ client }`, avec `activite_id, secteur_id, groupe_id`. Un champ omis conserve sa valeur. `groupId: null` retire le groupe. L’activité et le secteur restent obligatoires. |

`create_crm_establishment_from_agency` exige maintenant `activityId` et `sectorId`. `groupId` reste facultatif. Utiliser uniquement les UUID du référentiel de leur catégorie. `list_linked_clients` ajoute `activite_id, secteur_id, groupe_id, actif, needs_profile_completion`. Passer `incompleteOnly: true` pour limiter la réponse aux fiches liées auxquelles il manque l’activité ou le secteur.

La liste des doublons regroupe les fiches actives de même nom normalisé, celles partageant un SIRET ou un matricule et les noms dont la similarité trigramme atteint 0,84 (au moins dix caractères et au plus cinq caractères d’écart de longueur). Une fiche ne figure que dans un groupe. La fusion transfère les actions, contacts, prévisions et leurs historiques concernés. Elle archive la fiche absorbée et conserve son historique d’attribution et de conversion ainsi que tout réel manuel sur sa fiche d’origine. Une liaison agence unique peut suivre la fiche conservée. Le journal enregistre les deux identifiants, les compteurs et l’auteur. HTTP 409 indique deux liaisons incompatibles, un réel ERP ou dossier de prime sur la fiche absorbée, ou un conflit de matricule ou de prévision mensuelle. La fusion ne recalcule aucune donnée financière.
# Authentification commune CRM · contrat et état de l’activation

Base CRM `66fe31d`. La recette temporaire a utilisé uniquement la migration `crm_app_access_tickets` et le pont CRM, sans publication du navigateur CRM ni modification du dépôt App Agence. La connexion directe de secours reste disponible.

La session Supabase est remise directement au navigateur CRM de l’utilisateur sur l’origine CRM HTTPS. L’App Agence n’obtient que l’URL du ticket. Le JWT, le jeton de rafraîchissement et l’adresse du compte ne doivent être ni renvoyés à l’App, ni placés dans une URL, ni journalisés ou enregistrés par le pont.

## Contrat à reprendre côté App

Conserver `x-adaptel-sync-secret` exclusivement entre serveurs et générer un `requestId` UUID. Déduire `actor.agencyUserId` et le booléen `actor.isAdmin` d’une session App valide et d’un profil App actif lu côté serveur. Ignorer ces deux champs dans tout corps soumis par le navigateur. Vérifier également l’existence de l’utilisateur App cible avant de gérer son accès. Le rôle App ne confère aucun rôle CRM.

| Opération | Destinataire et paramètres |
|---|---|
| `list_crm_user_links` | `agency-crm-bridge`, admin App. Renvoie `{ links }`, avec `app_user_id`, `crm_user_id`, `changed_by_app_user_id`, `changed_at` et `profiles: { role, actif }` par liaison. |
| `set_crm_access` | `agency-crm-bridge`, admin App. `appUserId` et `mode: "existing"`, `crmUserId` et `role` pour relier explicitement un compte. `mode: "create"`, `prenom`, `nom` et `role` pour créer explicitement un compte avec adresse technique et mot de passe aléatoire. Les rôles sont `admin` et `commercial`. Réponse `{ enabled: true, crmUserId }`. `mode: "disable"` supprime la liaison, invalide ses tickets et désactive le profil CRM, puis renvoie `{ enabled: false }`. Révoquer avant un changement de compte lié. |
| `create_crm_login_ticket` | `agency-crm-bridge`, profil App actif. `appUserId` doit correspondre à l’acteur. Renvoie uniquement `{ url }` vers `/auth#crm_ticket=…`. Sans liaison active ou autorisée, 403. |
| `redeem_crm_login_ticket` | Fonction CRM dédiée. Appel POST depuis la page CRM avec `{ ticket }` dans le corps. Origine CRM exacte. La page retire le fragment avant l’appel. Réponse `{ access_token, refresh_token }` remise au seul navigateur CRM avec `Cache-Control: no-store`, puis `supabase.auth.setSession`. Cursor ne doit jamais appeler cette fonction depuis l’App. |

Messages à traiter côté App et CRM : 401 « Accès refusé » si le secret serveur manque ou est invalide, 403 « Accès CRM non autorisé » si le profil est inactif, non lié ou si l’appelant n’a pas les droits, 409 « Ce compte CRM ou ce compte App est déjà lié » si la liaison entre en conflit. Pour un ticket inconnu, expiré ou consommé, afficher « Ce lien est invalide, expiré ou déjà utilisé. Rouvrez le CRM depuis l’App Agence. » avec le lien de retour. En cas d’indisponibilité, inviter à rouvrir le CRM depuis l’App. L’App ne reçoit que l’URL `https://<origine-crm>/auth#crm_ticket=…`, qu’elle ne doit ni journaliser ni enregistrer.

Origine CRM de production : `https://adaptel-lyon-hub.vercel.app`. Les deux fonctions utilisent la même origine, modifiable via `CRM_APP_ORIGIN`. L’accès par ticket est activé dans cette version. `CRM_APP_ACCESS_ENABLED=false` suspend l’émission et le rachat. Il n’existe plus d’exception TEST CRM. Le secret du pont est contrôlé avant toute opération. Les opérations sensibles contournent le cache du journal qui archive les réponses usuelles. Le journal dédié ne contient que les identifiants, actions et horodatages. Le ticket brut existe seulement dans le fragment et dans le corps POST de rachat. En cas d’incident de transport pendant le provisionnement, réconcilier manuellement le compte technique avant une nouvelle création.

Recette Cursor : brancher les trois opérations du pont dans l’App, calculer `actor.isAdmin` et l’acteur à partir de la session serveur, et ajouter la case « Accès CRM » et le bouton d’ouverture. Fabien choisit une liaison de recette. Vérifier la connexion sans mot de passe, les droits du profil CRM, l’effacement du fragment et les refus pour un ticket rejoué, expiré ou un profil inactif. Conserver la connexion directe comme secours.

## Recette et critères de publication

1. Le profil de recette `821fada8-e9a4-423f-b3d1-d8c175f77115` existe dans Auth et dans `profiles` sur le projet `hwkhaxawsqvgarxlqzzd`. Rôle `commercial`, actif lors du contrôle. L’autorisation du pilote utilise exclusivement cet UUID. Prévoir un moyen vérifié de retirer les fonctions de recette et de restaurer la version précédente du pont.
2. Sur un environnement jetable appliquer seulement la migration `crm_app_access_tickets` et exécuter `tests/crm-app-login-tickets.sql`. Ne pas exécuter de `db push` global.
3. Le serveur lit l’adresse via `auth.admin.getUserById` uniquement après le contrôle du ticket et de l’UUID lié. Il l’utilise en mémoire pour `generateLink(type: "recovery")`, puis transmet uniquement le hash Auth à `verifyOtp`. Pour la recette serveur, conserver la session entière en mémoire et ne retourner que l’UUID vérifié, le rôle et les statuts. Vérifier les refus après réutilisation, après 60 s, sans secret, sans liaison et après désactivation.
4. Supprimer la liaison de recette avec `mode: "disable"` et confirmer le profil Test CRM inactif. Retirer les fonctions de recette si la preuve Auth échoue. Ne jamais activer l’interrupteur pendant ce chantier.

Résultat de la recette serveur : session réelle validée pour le profil pilote, rôle `commercial`. Refus 401 sans secret et 403 sans liaison, en cas de réutilisation, d’expiration ou d’inactivité. La durée initiale de 60 s a été vérifiée avant de faire expirer le ticket de test pour contrôler le refus. Le pont n’a créé aucune ligne de journal pour les opérations de recette. La session et la liaison ont été révoquées.

## Correctif RLS appliqué

État observé avant la phase 2 : **3 profils actifs, 1 inactif**. La migration `20261204165526_crm_require_active_profile` ajoute un contrôle restrictif au rôle authentifié sur les tables métier et les justificatifs privés dans `storage.objects`. Elle protège aussi le RPC des totaux de commissions qui s’exécute sous `SECURITY DEFINER`. Les politiques métier préexistantes continuent de définir les périmètres des profils actifs.

Le test transactionnel a comparé 23 relations lisibles par le rôle authentifié avant et après le correctif. Aucune différence pour Fabien, Céline et Hélène. TEST CRM n’avait plus aucune ligne visible et les essais d’écriture et de lecture du RPC ont été refusés. Les anciens liens signés de justificatifs peuvent rester valides jusqu’à leur expiration. Un profil désactivé ne peut plus en demander de nouveaux.
