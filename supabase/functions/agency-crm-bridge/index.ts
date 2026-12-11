// @ts-nocheck
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CRM_APP_OPERATIONS, DEFAULT_CRM_ORIGIN, privateJson } from "../_shared/crm-app-auth.ts";
import { crmAppAccess } from "./crm-app-access.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json" },
});
const clean = (value: unknown) => String(value ?? "").trim();
const validPeriod = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const validUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const nextPeriodStart = (periodCode: string) => {
  const [year, month] = periodCode.split("-").map(Number);
  const next = new Date(Date.UTC(year, month, 1));
  return next.toISOString().slice(0, 10);
};
const numberOrNull = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
const secureEqual = (left: string, right: string) => {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
};

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const expectedSecret = Deno.env.get("CRM_AGENCY_SYNC_SECRET");
  const providedSecret = request.headers.get("x-adaptel-sync-secret") ?? "";
  if (!url || !serviceKey || !expectedSecret) return json({ error: "Pont agence non configuré." }, 503);
  if (!providedSecret || !secureEqual(providedSecret, expectedSecret)) return json({ error: "Accès refusé." }, 401);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  let journalId: string | null = null;
  const respond = async (payload: unknown, status = 200) => {
    if (journalId) {
      await admin
        .from("agency_bridge_journal")
        .update({
          status: status >= 400 ? "error" : "success",
          response_status: status,
          response_body: payload,
          error_message: status >= 400 ? clean(payload?.error) || null : null,
          completed_at: new Date().toISOString(),
        })
        .eq("id", journalId);
    }
    return json(payload, status);
  };

  try {
    const body = await request.json();
    const operation = clean(body?.operation);
    const requestId = clean(body?.requestId);
    const actorAgencyUserId = clean(body?.actor?.agencyUserId);
    const actorName = [clean(body?.actor?.prenom), clean(body?.actor?.nom)].filter(Boolean).join(" ") || null;
    if (!validUuid(requestId) || !validUuid(actorAgencyUserId)) {
      return json({ error: "requestId et acteur agence valides obligatoires." }, 400);
    }

    // Ces opérations ont leur propre journal SQL. Le cache d'idempotence
    // habituel enregistre les réponses et ne doit jamais recevoir une URL ticket.
    if (CRM_APP_OPERATIONS.has(operation)) {
      try {
        return await crmAppAccess(admin, body, actorAgencyUserId, {
          enabled: Deno.env.get("CRM_APP_ACCESS_ENABLED"),
          crmOrigin: Deno.env.get("CRM_APP_ORIGIN") ?? DEFAULT_CRM_ORIGIN,
        });
      } catch {
        return privateJson({ error: "Opération CRM indisponible. Réessayez." }, 500);
      }
    }

    const { data: journal, error: journalError } = await admin
      .from("agency_bridge_journal")
      .insert({
        request_id: requestId,
        direction: "agence_vers_crm",
        operation,
        actor_agency_user_id: actorAgencyUserId,
        actor_name: actorName,
      })
      .select("id")
      .single();

    if (journalError) {
      const { data: previous } = await admin
        .from("agency_bridge_journal")
        .select("id, status, response_status, response_body, started_at")
        .eq("request_id", requestId)
        .eq("direction", "agence_vers_crm")
        .maybeSingle();
      if (previous?.status !== "processing" && previous?.response_body) {
        return json(previous.response_body, previous.response_status ?? 200);
      }
      const processingSince = previous?.started_at ? new Date(previous.started_at).getTime() : Date.now();
      if (!previous?.id || Date.now() - processingSince < 5 * 60 * 1000) {
        return json({ error: "Cette requête est déjà en cours de traitement." }, 409);
      }
      // Un worker interrompu ne doit pas bloquer définitivement un requestId.
      journalId = previous.id;
      await admin.from("agency_bridge_journal").update({
        status: "processing",
        response_status: null,
        response_body: null,
        error_message: null,
        started_at: new Date().toISOString(),
        completed_at: null,
        actor_agency_user_id: actorAgencyUserId,
        actor_name: actorName,
      }).eq("id", journalId);
    } else {
      journalId = journal.id;
    }

    if (["update_crm_erp_code", "create_crm_establishment_from_agency", "set_crm_commercial", "update_crm_establishment_profile"].includes(operation)) {
      if (!actorName) return await respond({ error: "Nom de l’auteur agence obligatoire." }, 400);
      if (operation !== "create_crm_establishment_from_agency" && !validUuid(clean(body.establishmentId))) {
        return await respond({ error: "Identifiant de fiche CRM invalide." }, 400);
      }
      const { data, error } = await admin.rpc("crm_manage_linked_establishment", {
        p_request_id: requestId, p_operation: operation, p_payload: body,
      });
      if (error?.code === "23505") return await respond({ error: "Ce client agence, matricule ERP ou SIRET est déjà utilisé." }, 409);
      if (error?.code === "P0002") return await respond({ error: error.message }, 404);
      if (error?.code === "42501") return await respond({ error: error.message }, 403);
      if (["22023", "22P02", "P0001"].includes(error?.code)) return await respond({ error: error.message }, 400);
      if (error) throw error;
      return json({ client: data });
    }

    if (operation === "list_crm_reference_values") {
      const { data, error } = await admin.from("parametrages").select("id, categorie, valeur")
        .in("categorie", ["activite", "secteur", "groupe"]).order("valeur").order("id");
      if (error) throw error;
      const keys = { activite: "activities", secteur: "sectors", groupe: "groups" };
      const values = { activities: [], sectors: [], groups: [] };
      for (const row of data ?? []) values[keys[row.categorie]].push({ id: row.id, valeur: row.valeur });
      return await respond(values);
    }

    if (operation === "list_crm_duplicates") {
      const { data, error } = await admin.rpc("list_crm_duplicate_groups");
      if (error) throw error;
      return await respond({ groups: data ?? [] });
    }

    if (operation === "merge_crm_establishments") {
      const keepId = clean(body?.keepId);
      const absorbId = clean(body?.absorbId);
      if (!actorName || !validUuid(keepId) || !validUuid(absorbId) || keepId === absorbId || body?.confirmed !== true) {
        return await respond({ error: "Deux fiches distinctes, la confirmation et le nom de l’auteur sont obligatoires." }, 400);
      }
      const { data, error } = await admin.rpc("merge_crm_establishments", {
        p_request_id: requestId, p_keep_id: keepId, p_absorb_id: absorbId, p_confirmed: true,
      });
      if (error?.code === "P0004" || error?.code === "23505") return await respond({ error: error.message }, 409);
      if (error?.code === "P0002") return await respond({ error: error.message }, 404);
      if (error?.code === "42501") return await respond({ error: error.message }, 403);
      if (error?.code === "22023") return await respond({ error: error.message }, 400);
      if (error) throw error;
      return json(data);
    }

    if (operation === "link_client") {
      const establishmentId = clean(body?.establishmentId);
      const agencyClientId = clean(body?.agencyClientId);
      const erpClientCode = clean(body?.erpClientCode);
      const siret = clean(body?.siret) || null;
      if (!establishmentId || !agencyClientId || !erpClientCode) return await respond({ error: "Fiche CRM, identifiant agence et matricule ERP obligatoires." }, 400);

      const { data: establishment, error: establishmentError } = await admin
        .from("establishments")
        .select("id, nom, agency_client_id, erp_client_code")
        .eq("id", establishmentId)
        .single();
      if (establishmentError || !establishment) return await respond({ error: "Fiche CRM introuvable." }, 404);
      if (establishment.agency_client_id && establishment.agency_client_id !== agencyClientId) return await respond({ error: "Cette fiche CRM est déjà liée à un autre client agence." }, 409);
      if (establishment.erp_client_code && establishment.erp_client_code !== erpClientCode) return await respond({ error: "Cette fiche CRM possède déjà un autre matricule ERP." }, 409);

      const [{ data: agencyConflict }, { data: erpConflict }] = await Promise.all([
        admin.from("establishments").select("id, nom").eq("agency_client_id", agencyClientId).neq("id", establishmentId).maybeSingle(),
        admin.from("establishments").select("id, nom").eq("erp_client_code", erpClientCode).neq("id", establishmentId).maybeSingle(),
      ]);
      if (agencyConflict || erpConflict) return await respond({ error: "Ce client agence ou ce matricule ERP est déjà relié à une autre fiche CRM." }, 409);

      const { data, error } = await admin
        .from("establishments")
        .update({
          agency_client_id: agencyClientId,
          erp_client_code: erpClientCode,
          siret,
        })
        .eq("id", establishmentId)
        .select("id, nom, statut, agency_client_id, erp_client_code, siret, commercial_id, client_triggered_by, client_triggered_at")
        .single();
      if (error) return await respond({ error: error.message }, 400);
      return await respond({ client: data });
    }

    if (operation === "list_linkable_crm_prospects") {
      const search = clean(body?.search).slice(0, 120);
      if (!search) return await respond({ prospects: [] });
      const { data, error } = await admin.rpc("search_crm_establishments", { p_query: search, p_linkable: true });
      if (error) throw error;
      const prospects = (data ?? []).map(({ id, nom, adresse, code_postal, ville, siret, statut, erp_client_code, commercial_id, created_at }) =>
        ({ id, nom, adresse, code_postal, ville, siret, statut, erp_client_code, commercial_id, created_at }));
      return await respond({ prospects });
    }

    if (operation === "list_linked_clients") {
      const agencyClientId = clean(body?.agencyClientId);
      const pageSize = 1000;
      const clients = [];
      for (let offset = 0; ; offset += pageSize) {
        let query = admin.from("establishments")
          .select("id, nom, statut, agency_client_id, erp_client_code, commercial_id, is_agency, client_triggered_by, client_triggered_at, activite_id, secteur_id, groupe_id, actif")
          .not("agency_client_id", "is", null);
        if (agencyClientId) query = query.eq("agency_client_id", agencyClientId);
        if (body?.incompleteOnly === true) query = query.or("activite_id.is.null,secteur_id.is.null");
        const { data, error } = await query.order("nom").order("id").range(offset, offset + pageSize - 1);
        if (error) throw error;
        for (const row of data ?? []) clients.push({ ...row, needs_profile_completion: !row.activite_id || !row.secteur_id });
        if ((data?.length ?? 0) < pageSize) break;
      }
      return await respond({ clients });
    }

    if (operation === "list_unlinked_clients") {
      const { data, error } = await admin.from("establishments").select("id, nom, siret, erp_client_code, commercial_id, client_triggered_by").eq("statut", "client").eq("actif", true).is("agency_client_id", null).order("nom");
      if (error) throw error;
      return await respond({ clients: data ?? [] });
    }

    if (operation === "list_crm_planning_estimates") {
      const periodCode = clean(body?.periodCode);
      if (!validPeriod(periodCode)) return await respond({ error: "Mois invalide." }, 400);

      const pageSize = 1000;
      const estimates = [];
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await admin.from("previsions_clients")
          .select("id, chiffre_affaires_estime_planning, planning_synced_at, client:establishments!previsions_clients_etablissement_id_fkey!inner(nom, agency_client_id)")
          .eq("period_code", periodCode).not("planning_synced_at", "is", null)
          .not("client.agency_client_id", "is", null).order("id").range(offset, offset + pageSize - 1);
        if (error) throw error;
        for (const row of data ?? []) {
          estimates.push({
            agencyClientId: row.client.agency_client_id, nom: row.client.nom,
            chiffre_affaires_estime_planning: row.chiffre_affaires_estime_planning,
            planning_synced_at: row.planning_synced_at,
          });
        }
        if ((data?.length ?? 0) < pageSize) break;
      }
      return await respond({ periodCode, estimates });
    }

    if (operation === "sync_planning_estimates") {
      const items = Array.isArray(body?.items) ? body.items : [body];
      if (items.length === 0 || items.length > 500) return await respond({ error: "Lot vide ou trop volumineux." }, 400);
      const results = [];
      for (const item of items) {
        const agencyClientId = clean(item?.agencyClientId);
        const periodCode = clean(item?.periodCode);
        const revenue = numberOrNull(item?.estimatedRevenue);
        const margin = item?.estimatedMargin == null ? null : numberOrNull(item.estimatedMargin);
        if (!agencyClientId || !validPeriod(periodCode) || revenue === null || revenue < 0 || (item?.estimatedMargin != null && margin === null)) {
          results.push({ agencyClientId, ok: false, error: "Données invalides." });
          continue;
        }
        const { data: establishment, error: clientError } = await admin.from("establishments").select("id, commercial_id, is_agency").eq("agency_client_id", agencyClientId).maybeSingle();
        const userId = establishment?.commercial_id ?? null;
        if (clientError || !establishment || (!userId && !establishment.is_agency)) {
          results.push({ agencyClientId, ok: false, error: "Client non rapproché ou sans commercial." });
          continue;
        }
        const planningValues = { user_id: userId, etablissement_id: establishment.id, period_code: periodCode, chiffre_affaires_estime_planning: revenue, planning_synced_at: new Date().toISOString() };
        if (margin !== null) planningValues.marge_estimee_planning = margin;
        const { error } = await admin.from("previsions_clients").upsert(planningValues, { onConflict: "etablissement_id,period_code" });
        results.push({ agencyClientId, ok: !error, error: error?.message });
      }
      return await respond({ results, successCount: results.filter((item) => item.ok).length });
    }

    if (operation === "set_crm_objectives") {
      const userId = clean(body?.userId);
      const periodCode = clean(body?.periodCode);
      const revenue = numberOrNull(body?.objectiveRevenue);
      const margin = numberOrNull(body?.objectiveMargin);
      if (!userId || !validPeriod(periodCode) || revenue === null || revenue < 0 || margin === null || margin < 0) return await respond({ error: "Objectifs invalides." }, 400);
      let marginReference = clean(body?.marginReference);
      if (!marginReference) {
        const { data: existingObjective, error: existingObjectiveError } = await admin
          .from("objectifs_financiers")
          .select("reference_marge")
          .eq("user_id", userId)
          .eq("period_code", periodCode)
          .maybeSingle();
        if (existingObjectiveError) throw existingObjectiveError;
        marginReference = existingObjective?.reference_marge ?? "avant_cet";
      }
      if (!["avant_cet", "apres_cet"].includes(marginReference)) return await respond({ error: "Objectifs invalides." }, 400);
      const { error } = await admin.from("objectifs_financiers").upsert({ user_id: userId, period_code: periodCode, objectif_ca: revenue, objectif_marge: margin, reference_marge: marginReference }, { onConflict: "user_id,period_code" });
      if (error) throw error;
      if (body?.activityObjectives && typeof body.activityObjectives === "object") {
        const activityTypes = ["visite", "rdv", "phoning", "mailing"];
        const activityRows = activityTypes.map((actionType) => ({
          user_id: userId,
          action_type: actionType,
          objectif: numberOrNull(body.activityObjectives[actionType]),
          period_type: "mois",
          period_code: periodCode,
        }));
        if (activityRows.some((row) => row.objectif === null || row.objectif < 0)) return await respond({ error: "Objectifs d'activité invalides." }, 400);
        const { error: deleteError } = await admin.from("objectifs_actions").delete().eq("user_id", userId).eq("period_type", "mois").eq("period_code", periodCode);
        if (deleteError) throw deleteError;
        const { error: insertError } = await admin.from("objectifs_actions").insert(activityRows);
        if (insertError) throw insertError;
      }
      return await respond({ ok: true });
    }

    if (operation === "get_crm_agency_objective" || operation === "set_crm_agency_objective") {
      const periodCode = clean(body?.periodCode);
      if (!validPeriod(periodCode)) return await respond({ error: "Mois invalide." }, 400);
      let query = admin.from("objectifs_financiers_agence");
      if (operation === "set_crm_agency_objective") {
        const revenue = numberOrNull(body?.objectiveRevenue);
        const margin = numberOrNull(body?.objectiveMargin);
        if (revenue === null || margin === null || Math.min(revenue, margin) < 0 || Math.max(revenue, margin) > 999999999999.99) {
          return await respond({ error: "Objectif agence invalide." }, 400);
        }
        query = query.upsert({ period_code: periodCode, objectif_ca: revenue, objectif_marge: margin }, { onConflict: "period_code" });
      }
      const selected = query.select("period_code, objectif_ca, objectif_marge, updated_at");
      const { data, error } = await (operation === "get_crm_agency_objective" ? selected.eq("period_code", periodCode).maybeSingle() : selected.single());
      if (error) throw error;
      return await respond({ objective: data ? { periodCode: data.period_code, objectiveRevenue: data.objectif_ca, objectiveMargin: data.objectif_marge, updatedAt: data.updated_at } : null });
    }

    if (operation === "get_crm_action_objectives" || operation === "set_crm_action_objectives") {
      const userId = clean(body?.userId);
      const periodCode = clean(body?.periodCode);
      const types = ["visite", "phoning", "mailing", "rdv"];
      if (!validUuid(userId) || !validPeriod(periodCode)) return await respond({ error: "Commercial ou mois invalide." }, 400);
      if (operation === "set_crm_action_objectives") {
        const values = body?.activityObjectives;
        if (types.some((type) => !Number.isInteger(values?.[type]) || values[type] < 0 || values[type] > 2147483647)) {
          return await respond({ error: "Les quatre objectifs d’activité doivent être des entiers positifs ou nuls." }, 400);
        }
        const { error } = await admin.rpc("save_crm_action_objectives", {
          p_user_id: userId, p_period_code: periodCode, p_visite: values.visite,
          p_phoning: values.phoning, p_mailing: values.mailing, p_rdv: values.rdv,
        });
        if (error) throw error;
        return await respond({ ok: true });
      }

      const { data, error } = await admin.from("objectifs_actions").select("action_type, objectif")
        .eq("user_id", userId).eq("period_code", periodCode).eq("period_type", "mois").in("action_type", types)
        .order("updated_at", { ascending: false }).order("id", { ascending: false });
      if (error) throw error;
      const activityObjectives = Object.fromEntries(types.map((type) => [type, (data ?? []).find((item) => item.action_type === type)?.objectif ?? null]));
      return await respond({ userId, periodCode, activityObjectives });
    }

    if (operation === "list_pending_crm_commissions") {
      const offset = body?.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483546) return await respond({ error: "Position de liste invalide." }, 400);
      const { data, error } = await admin.from("establishments")
        .select("id, nom, statut, commercial_id, client_triggered_by, client_triggered_at, client_conversion_history, prime_declared_at")
        .eq("prime_status", "a_valider").order("prime_declared_at").order("id").range(offset, offset + 100);
      if (error) throw error;
      const clients = (data ?? []).slice(0, 100).map((item) => {
        const event = item.client_conversion_history?.at(-1);
        return {
          establishmentId: item.id, name: item.nom, status: item.statut, commercialId: item.commercial_id,
          declarantId: item.client_triggered_by, triggeredOn: item.client_triggered_at, declaredAt: item.prime_declared_at,
          needsHistoryReview: event?.needs_history_review === true, declarationEvidence: event?.manual_evidence ?? null,
        };
      });
      return await respond({ clients, nextOffset: (data?.length ?? 0) > 100 ? offset + 100 : null });
    }

    if (operation === "review_crm_commission") {
      const establishmentId = clean(body?.establishmentId);
      const declaredAt = clean(body?.declaredAt);
      const decision = clean(body?.decision);
      if (!validUuid(establishmentId) || !Number.isFinite(Date.parse(declaredAt)) || !["validee", "refusee"].includes(decision) || !actorName) {
        return await respond({ error: "Déclaration, décision et nom de l’auteur agence obligatoires." }, 400);
      }
      const { data, error } = await admin.rpc("review_crm_commission_client", {
        p_establishment_id: establishmentId, p_declared_at: declaredAt, p_decision: decision,
        p_actor_id: actorAgencyUserId, p_actor_name: actorName, p_request_id: requestId,
        p_manual_evidence: clean(body?.manualEvidence).slice(0, 1000) || null,
      });
      if (error?.code === "P0002") return await respond({ error: error.message }, 409);
      if (error?.code === "22023") return await respond({ error: error.message }, 400);
      if (error) throw error;
      return await respond(data);
    }

    if (operation === "list_commission_details") {
      const year = Number(body?.year);
      const commercialId = clean(body?.commercialId);
      if (!Number.isInteger(year) || year < 2020 || year > 2100) {
        return await respond({ error: "Année invalide." }, 400);
      }
      if (commercialId && !validUuid(commercialId)) return await respond({ error: "Commercial invalide." }, 400);
      let detailsQuery = admin
        .from("performances_clients")
        .select("period_code, etablissement_id, chiffre_affaires, marge, prime_taux, prime_montant, prime_beneficiaire_id, user_id, establishment:establishments!performances_clients_etablissement_id_fkey(nom), commercial:profiles!performances_clients_user_id_fkey(prenom, nom), beneficiary:profiles!performances_clients_prime_beneficiaire_id_fkey(prenom, nom)")
        .eq("statut_cloture", "confirme")
        .not("prime_montant", "is", null)
        .gte("period_code", `${year}-01`)
        .lte("period_code", `${year}-12`)
        .order("period_code", { ascending: true })
        .order("etablissement_id", { ascending: true })
        .range(0, 4999);
      if (commercialId) detailsQuery = detailsQuery.eq("prime_beneficiaire_id", commercialId);
      const { data, error } = await detailsQuery;
      if (error) throw error;
      const person = (profile: { prenom?: string | null; nom?: string | null } | null) =>
        [profile?.prenom, profile?.nom].filter(Boolean).join(" ") || null;
      return await respond({
        year,
        details: (data ?? []).map((row) => ({
          periodCode: row.period_code,
          establishmentId: row.etablissement_id,
          client: row.establishment?.nom ?? "",
          commercialId: row.user_id,
          commercial: person(row.commercial),
          beneficiaryId: row.prime_beneficiaire_id,
          beneficiary: person(row.beneficiary),
          rate: row.prime_taux,
          amount: row.prime_montant,
        })),
      });
    }

    if (operation === "get_commission_rules") {
      const { data, error } = await admin
        .from("commission_rules")
        .select("effective_from, month_from, month_to, base_rate, bonus_rate, margin_basis, actor_agency_user_id, actor_name, created_at")
        .order("effective_from", { ascending: false })
        .order("month_from", { ascending: true });
      if (error) throw error;
      return await respond({ rules: data ?? [] });
    }

    if (operation === "set_commission_rules") {
      const effectiveFrom = clean(body?.effectiveFrom);
      const rules = Array.isArray(body?.rules) ? body.rules : [];
      const normalized = rules.map((rule) => ({
        monthFrom: Number(rule?.monthFrom),
        monthTo: rule?.monthTo == null ? null : Number(rule.monthTo),
        baseRate: numberOrNull(rule?.baseRate),
        bonusRate: numberOrNull(rule?.bonusRate) ?? 0,
      }));
      const expectedTiers = [[1, 12], [13, 24], [25, null]];
      const validRules = normalized.length === 3 && normalized.every((rule, index) =>
        rule.monthFrom === expectedTiers[index][0]
        && rule.monthTo === expectedTiers[index][1]
        && rule.baseRate !== null && rule.baseRate >= 0 && rule.baseRate <= 1
        && rule.bonusRate >= 0 && rule.bonusRate <= 1
      );
      if (!validPeriod(effectiveFrom) || !validRules) {
        return await respond({ error: "Barème de prime invalide." }, 400);
      }
      const { data, error } = await admin.rpc("insert_commission_rules_v1", {
        p_effective_from: effectiveFrom,
        p_rules: normalized,
        p_actor_agency_user_id: actorAgencyUserId,
        p_actor_name: actorName,
      });
      if (error) return await respond({ error: error.message }, 409);
      return await respond({ rules: data ?? [] });
    }

    if (operation === "get_crm_dashboard") {
      const userId = clean(body?.userId);
      const periodCode = clean(body?.periodCode);
      if (!validPeriod(periodCode)) return await respond({ error: "Mois obligatoire." }, 400);
      const startDate = `${periodCode}-01`;
      const endDate = nextPeriodStart(periodCode);
      let targetsQuery = admin.from("objectifs_financiers").select("user_id, objectif_ca, objectif_marge, reference_marge").eq("period_code", periodCode);
      let forecastsQuery = admin.from("previsions_clients").select("chiffre_affaires_previsionnel, marge_previsionnelle, chiffre_affaires_estime_planning, marge_estimee_planning").eq("period_code", periodCode);
      let actualsQuery = admin.from("performances_clients").select("user_id, chiffre_affaires, marge, marge_apres_cet, heures_facturees, statut_cloture").eq("period_code", periodCode);
      let actionsQuery = admin.from("actions").select("type").eq("statut_action", "effectue").gte("date_action", startDate).lt("date_action", endDate);
      let activityTargetsQuery = admin.from("objectifs_actions").select("action_type, objectif").eq("period_type", "mois").eq("period_code", periodCode);
      let prospectsQuery = admin.from("establishments").select("id", { count: "exact", head: true }).eq("statut", "prospect").gte("created_at", startDate).lt("created_at", endDate);
      let clientsQuery = admin.from("establishments").select("id", { count: "exact", head: true }).eq("statut", "client").gte("client_triggered_at", startDate).lt("client_triggered_at", endDate);
      if (userId && userId !== "tous") {
        targetsQuery = targetsQuery.eq("user_id", userId);
        forecastsQuery = forecastsQuery.eq("user_id", userId);
        actualsQuery = actualsQuery.eq("user_id", userId);
        actionsQuery = actionsQuery.eq("user_id", userId);
        activityTargetsQuery = activityTargetsQuery.eq("user_id", userId);
        prospectsQuery = prospectsQuery.eq("commercial_id", userId);
        clientsQuery = clientsQuery.eq("commercial_id", userId);
      }
      const [targets, forecasts, actuals, actions, activityTargets, prospects, clients] = await Promise.all([
        targetsQuery,
        forecastsQuery,
        actualsQuery,
        actionsQuery,
        activityTargetsQuery,
        prospectsQuery,
        clientsQuery,
      ]);
      for (const result of [targets, forecasts, actuals, actions, activityTargets, prospects, clients]) if (result.error) throw result.error;
      const sum = (rows: unknown[], key: string) => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
      const forecastRows = forecasts.data ?? [];
      const actualRows = actuals.data ?? [];
      const confirmedActualRows = actualRows.filter((row) => row.statut_cloture === "confirme");
      const actionCounts = { phoning: 0, mailing: 0, visite: 0, rdv: 0 };
      for (const action of actions.data ?? []) if (action.type in actionCounts) actionCounts[action.type] += 1;
      const actionObjectives = { phoning: 0, mailing: 0, visite: 0, rdv: 0 };
      for (const objective of activityTargets.data ?? []) if (objective.action_type in actionObjectives) actionObjectives[objective.action_type] += Number(objective.objectif ?? 0);
      const actualRevenue = sum(confirmedActualRows, "chiffre_affaires");
      const referenceByUser = new Map((targets.data ?? []).map((target) => [target.user_id, target.reference_marge ?? "avant_cet"]));
      const actualMargin = confirmedActualRows.reduce((total, row) => total + Number(referenceByUser.get(row.user_id) === "apres_cet" ? row.marge_apres_cet ?? 0 : row.marge ?? 0), 0);
      const hoursBilled = sum(confirmedActualRows, "heures_facturees");
      return await respond({
        periodCode,
        scope: userId && userId !== "tous" ? { userId } : { allCommercials: true },
        objectives: { revenue: sum(targets.data ?? [], "objectif_ca"), margin: sum(targets.data ?? [], "objectif_marge"), activity: actionObjectives, marginReference: userId && userId !== "tous" ? ((targets.data ?? [])[0]?.reference_marge ?? "avant_cet") : null },
        commercialForecast: { revenue: sum(forecastRows, "chiffre_affaires_previsionnel"), margin: sum(forecastRows, "marge_previsionnelle") },
        planningEstimate: { revenue: sum(forecastRows, "chiffre_affaires_estime_planning"), margin: null },
        actuals: { revenue: actualRevenue, margin: actualMargin, hoursBilled, marginRate: actualRevenue > 0 ? actualMargin / actualRevenue : 0, confirmed: actualRows.length > 0 && actualRows.every((row) => row.statut_cloture === "confirme") },
        activity: actionCounts,
        acquisition: { newProspects: prospects.count ?? 0, newClients: clients.count ?? 0 },
      });
    }

    if (operation === "list_crm_portfolio") {
      const userId = clean(body?.userId);
      let establishmentsQuery = admin
        .from("establishments")
        .select("id, nom, statut, ville, siret, erp_client_code, agency_client_id, commercial_id, client_triggered_by, client_triggered_at")
        .eq("actif", true)
        .order("nom")
        .range(0, 4999);
      if (userId && userId !== "tous") {
        if (!validUuid(userId)) return await respond({ error: "Commercial invalide." }, 400);
        establishmentsQuery = establishmentsQuery.eq("commercial_id", userId);
      }
      const { data: establishments, error: establishmentsError } = await establishmentsQuery;
      if (establishmentsError) throw establishmentsError;
      const establishmentIds = (establishments ?? []).map((item) => item.id);
      const lastActionByEstablishment = new Map<string, string>();
      for (let offset = 0; offset < establishmentIds.length; offset += 100) {
        const ids = establishmentIds.slice(offset, offset + 100);
        if (ids.length === 0) continue;
        const { data: actions, error: actionsError } = await admin.rpc("crm_last_action_dates", {
          p_establishment_ids: ids,
        });
        if (actionsError) throw actionsError;
        for (const action of actions ?? []) {
          lastActionByEstablishment.set(action.establishment_id, action.last_action_date);
        }
      }
      return await respond({
        establishments: (establishments ?? []).map((item) => ({
          ...item,
          last_action_date: lastActionByEstablishment.get(item.id) ?? null,
        })),
      });
    }

    if (operation === "get_crm_annual_report") {
      const userId = clean(body?.userId);
      const year = Number(body?.year);
      if (!Number.isInteger(year) || year < 2020 || year > 2100) return await respond({ error: "Année invalide." }, 400);
      if (userId && userId !== "tous" && !validUuid(userId)) return await respond({ error: "Commercial invalide." }, 400);
      const start = `${year}-01`;
      const end = `${year}-12`;
      const previousStart = `${year - 1}-01`;
      const previousEnd = `${year - 1}-12`;
      let targetsQuery = admin.from("objectifs_financiers").select("user_id, period_code, objectif_ca, objectif_marge, reference_marge").gte("period_code", start).lte("period_code", end).range(0, 4999);
      let forecastsQuery = admin.from("previsions_clients").select("period_code, chiffre_affaires_previsionnel, chiffre_affaires_estime_planning").gte("period_code", start).lte("period_code", end).range(0, 4999);
      let currentActualsQuery = admin.from("performances_clients").select("user_id, period_code, etablissement_id, chiffre_affaires, marge, marge_apres_cet, heures_facturees, statut_cloture").gte("period_code", start).lte("period_code", end).range(0, 4999);
      let commissionsQuery = admin.from("performances_clients").select("period_code, prime_montant, statut_cloture").gte("period_code", start).lte("period_code", end).eq("statut_cloture", "confirme").range(0, 4999);
      let previousActualsQuery = admin.from("performances_clients").select("period_code, chiffre_affaires").gte("period_code", previousStart).lte("period_code", previousEnd).eq("statut_cloture", "confirme").range(0, 4999);
      if (userId && userId !== "tous") {
        targetsQuery = targetsQuery.eq("user_id", userId);
        forecastsQuery = forecastsQuery.eq("user_id", userId);
        currentActualsQuery = currentActualsQuery.eq("user_id", userId);
        commissionsQuery = commissionsQuery.eq("prime_beneficiaire_id", userId);
        previousActualsQuery = previousActualsQuery.eq("user_id", userId);
      }
      const [targets, forecasts, currentActuals, commissions, previousActuals] = await Promise.all([targetsQuery, forecastsQuery, currentActualsQuery, commissionsQuery, previousActualsQuery]);
      for (const result of [targets, forecasts, currentActuals, commissions, previousActuals]) if (result.error) throw result.error;

      const sumByPeriod = (rows: unknown[], periodCode: string, key: string) => rows
        .filter((row) => row.period_code === periodCode)
        .reduce((total, row) => total + Number(row[key] ?? 0), 0);
      const months = Array.from({ length: 12 }, (_, index) => {
        const month = String(index + 1).padStart(2, "0");
        const periodCode = `${year}-${month}`;
        const previousPeriodCode = `${year - 1}-${month}`;
        const allActualRows = (currentActuals.data ?? []).filter((row) => row.period_code === periodCode);
        const confirmedRows = allActualRows.filter((row) => row.statut_cloture === "confirme");
        const actualRevenue = confirmedRows.reduce((total, row) => total + Number(row.chiffre_affaires ?? 0), 0);
        const periodTargets = (targets.data ?? []).filter((row) => row.period_code === periodCode);
        const referenceByUser = new Map(periodTargets.map((target) => [target.user_id, target.reference_marge ?? "avant_cet"]));
        const actualMarginBeforeCet = confirmedRows.reduce((total, row) => total + Number(row.marge ?? 0), 0);
        const actualMarginAfterCet = confirmedRows.reduce((total, row) => total + Number(row.marge_apres_cet ?? 0), 0);
        const actualMargin = confirmedRows.reduce((total, row) => total + Number(referenceByUser.get(row.user_id) === "apres_cet" ? row.marge_apres_cet ?? 0 : row.marge ?? 0), 0);
        const hoursBilled = confirmedRows.reduce((total, row) => total + Number(row.heures_facturees ?? 0), 0);
        const commission = sumByPeriod(commissions.data ?? [], periodCode, "prime_montant");
        return {
          periodCode,
          objectiveRevenue: sumByPeriod(targets.data ?? [], periodCode, "objectif_ca"),
          objectiveMargin: sumByPeriod(targets.data ?? [], periodCode, "objectif_marge"),
          forecastRevenue: sumByPeriod(forecasts.data ?? [], periodCode, "chiffre_affaires_previsionnel"),
          planningRevenue: sumByPeriod(forecasts.data ?? [], periodCode, "chiffre_affaires_estime_planning"),
          actualRevenue,
          actualMargin,
          actualMarginBeforeCet,
          actualMarginAfterCet,
          hoursBilled,
          confirmed: allActualRows.length > 0 && allActualRows.every((row) => row.statut_cloture === "confirme"),
          previousYearRevenue: sumByPeriod(previousActuals.data ?? [], previousPeriodCode, "chiffre_affaires"),
          commission,
        };
      });
      return await respond({ months });
    }

    if (operation === "list_crm_agenda") {
      const userId = clean(body?.userId);
      const from = clean(body?.from);
      const to = clean(body?.to);
      if (!validDate(from) || !validDate(to) || from > to) return await respond({ error: "Période invalide." }, 400);
      if (userId && userId !== "tous" && !validUuid(userId)) return await respond({ error: "Commercial invalide." }, 400);
      const pageSize = 1000;
      const events = [];
      for (let offset = 0; ; offset += pageSize) {
        let actionsQuery = admin.from("actions")
          .select("id, date_action, type, statut_action, user_id, client:establishments!actions_etablissement_id_fkey(nom), commercial:profiles!actions_user_id_fkey(prenom, nom)")
          .gte("date_action", from).lte("date_action", to)
          .order("date_action").order("id").range(offset, offset + pageSize - 1);
        if (userId && userId !== "tous") actionsQuery = actionsQuery.eq("user_id", userId);
        const { data, error } = await actionsQuery;
        if (error) {
          console.error("list_crm_agenda", error.code, error.message);
          throw error;
        }
        for (const item of data ?? []) {
          events.push({
            id: item.id,
            date: item.date_action,
            type: item.type,
            statut: item.statut_action,
            etablissement: item.client?.nom ?? null,
            commercialId: item.user_id,
            commercialNom: item.commercial ? [item.commercial.prenom, item.commercial.nom].filter(Boolean).join(" ") : null,
          });
        }
        if ((data?.length ?? 0) < pageSize) break;
      }
      return await respond({ events });
    }

    if (operation === "get_crm_objectives_history") {
      const userId = clean(body?.userId);
      const year = Number(body?.year);
      if (!validUuid(userId) || !Number.isInteger(year) || year < 2020 || year > 2100) return await respond({ error: "Commercial ou année invalide." }, 400);
      const { data: history, error: historyError } = await admin
        .from("financial_change_history")
        .select("period_code, before_data, after_data, changed_by, changed_at")
        .eq("record_type", "objectif_financier")
        .eq("user_id", userId)
        .gte("period_code", `${year}-01`)
        .lte("period_code", `${year}-12`)
        .order("changed_at", { ascending: false })
        .range(0, 4999);
      if (historyError) throw historyError;
      const authorIds = [...new Set((history ?? []).map((item) => item.changed_by).filter(Boolean))];
      const { data: profiles, error: profilesError } = authorIds.length
        ? await admin.from("profiles").select("id, prenom, nom").in("id", authorIds)
        : { data: [], error: null };
      if (profilesError) throw profilesError;
      const authorById = new Map((profiles ?? []).map((item) => [item.id, [item.prenom, item.nom].filter(Boolean).join(" ")]));
      const fields = [
        { key: "objectif_ca", label: "Objectif CA" },
        { key: "objectif_marge", label: "Objectif marge" },
      ];
      const changes = [];
      for (const item of history ?? []) {
        for (const field of fields) {
          const before = item.before_data?.[field.key] == null ? null : Number(item.before_data[field.key]);
          const after = item.after_data?.[field.key] == null ? null : Number(item.after_data[field.key]);
          if (before === after) continue;
          changes.push({
            periodCode: item.period_code,
            field: field.label,
            before,
            after,
            author: item.changed_by ? authorById.get(item.changed_by) ?? null : "App agence",
            changedAt: item.changed_at,
          });
        }
      }
      return await respond({ changes });
    }

    if (operation === "list_expense_periods") {
      const userId = clean(body?.userId);
      const fromPeriod = clean(body?.fromPeriod) || `${new Date().getUTCFullYear()}-01`;
      const toPeriod = clean(body?.toPeriod) || `${new Date().getUTCFullYear()}-12`;
      if (!validPeriod(fromPeriod) || !validPeriod(toPeriod) || fromPeriod > toPeriod) {
        return await respond({ error: "Période invalide." }, 400);
      }
      if (userId && userId !== "tous" && !validUuid(userId)) {
        return await respond({ error: "Commercial invalide." }, 400);
      }
      let periodsQuery = admin
        .from("expense_periods")
        .select("id, user_id, period_code, status, mileage_km_snapshot, mileage_amount_snapshot, submitted_at, correction_reason, validated_at, closed_at, payroll_reference, created_at, updated_at")
        .gte("period_code", fromPeriod)
        .lte("period_code", toPeriod)
        .order("period_code", { ascending: false });
      if (userId && userId !== "tous") periodsQuery = periodsQuery.eq("user_id", userId);
      const { data: periods, error: periodsError } = await periodsQuery;
      if (periodsError) throw periodsError;
      const periodIds = (periods ?? []).map((period) => period.id);
      const profileIds = [...new Set((periods ?? []).map((period) => period.user_id))];
      const [{ data: items, error: itemsError }, { data: trips, error: tripsError }, { data: adjustments, error: adjustmentsError }, { data: profiles, error: profilesError }] = await Promise.all([
        periodIds.length ? admin.from("expense_items").select("period_id, amount, category_id, expense_categories(code, label, is_meal)").in("period_id", periodIds) : Promise.resolve({ data: [], error: null }),
        periodIds.length ? admin.from("expense_trips").select("period_id, total_km").in("period_id", periodIds) : Promise.resolve({ data: [], error: null }),
        periodIds.length ? admin.from("expense_adjustments").select("period_id, amount_delta, kilometers_delta").in("period_id", periodIds) : Promise.resolve({ data: [], error: null }),
        profileIds.length ? admin.from("profiles").select("id, prenom, nom").in("id", profileIds) : Promise.resolve({ data: [], error: null }),
      ]);
      if (itemsError || tripsError || adjustmentsError || profilesError) throw itemsError ?? tripsError ?? adjustmentsError ?? profilesError;
      const profileById = new Map((profiles ?? []).map((profile) => [profile.id, [profile.prenom, profile.nom].filter(Boolean).join(" ")]));
      return await respond({
        periods: (periods ?? []).map((period) => {
          const periodItems = (items ?? []).filter((item) => item.period_id === period.id);
          const expensesAmount = periodItems.reduce((sum, item) => sum + Number(item.amount ?? 0), 0);
          const mealsAmount = periodItems.filter((item) => item.expense_categories?.is_meal).reduce((sum, item) => sum + Number(item.amount ?? 0), 0);
          const expenseBreakdown = Object.values(periodItems.reduce((acc, item) => {
            const code = item.expense_categories?.code ?? "other";
            if (!acc[code]) acc[code] = { code, label: item.expense_categories?.label ?? "Autres", amount: 0 };
            acc[code].amount += Number(item.amount ?? 0);
            return acc;
          }, {}));
          const periodAdjustments = (adjustments ?? []).filter((item) => item.period_id === period.id);
          const adjustmentAmount = periodAdjustments.reduce((sum, item) => sum + Number(item.amount_delta ?? 0), 0);
          const adjustmentKilometers = periodAdjustments.reduce((sum, item) => sum + Number(item.kilometers_delta ?? 0), 0);
          const declaredKilometers = (trips ?? []).filter((trip) => trip.period_id === period.id).reduce((sum, trip) => sum + Number(trip.total_km ?? 0), 0);
          return {
            id: period.id,
            userId: period.user_id,
            commercialName: profileById.get(period.user_id) ?? null,
            periodCode: period.period_code,
            status: period.status,
            declaredKilometers: declaredKilometers + adjustmentKilometers,
            reimbursableKilometers: Number(period.mileage_km_snapshot ?? 0) + adjustmentKilometers,
            mileageAmount: Number(period.mileage_amount_snapshot ?? 0),
            expensesAmount,
            mealsAmount,
            expenseBreakdown,
            adjustmentAmount,
            adjustmentKilometers,
            totalReimbursement: Number(period.mileage_amount_snapshot ?? 0) + expensesAmount + adjustmentAmount,
            submittedAt: period.submitted_at,
            correctionReason: period.correction_reason,
            validatedAt: period.validated_at,
            closedAt: period.closed_at,
            payrollReference: period.payroll_reference,
            updatedAt: period.updated_at,
          };
        }),
      });
    }

    if (operation === "get_expense_period") {
      const periodId = clean(body?.periodId);
      if (!validUuid(periodId)) return await respond({ error: "Période de frais invalide." }, 400);
      const { data: period, error: periodError } = await admin
        .from("expense_periods")
        .select("*")
        .eq("id", periodId)
        .maybeSingle();
      if (periodError) throw periodError;
      if (!period) return await respond({ error: "Période introuvable." }, 404);
      const [{ data: trips, error: tripsError }, { data: items, error: itemsError }, { data: history, error: historyError }, { data: adjustments, error: adjustmentsError }] = await Promise.all([
        admin.from("expense_trips").select("*, expense_trip_legs(*), expense_trip_actions(action_id)").eq("period_id", periodId).order("travel_date"),
        admin.from("expense_items").select("*, expense_categories(code, label, is_meal)").eq("period_id", periodId).order("expense_date"),
        admin.from("expense_period_history").select("*").eq("period_id", periodId).order("created_at", { ascending: false }),
        admin.from("expense_adjustments").select("*").eq("period_id", periodId).order("created_at", { ascending: false }),
      ]);
      if (tripsError || itemsError || historyError || adjustmentsError) throw tripsError ?? itemsError ?? historyError ?? adjustmentsError;
      return await respond({ period, trips: trips ?? [], expenses: items ?? [], history: history ?? [], adjustments: adjustments ?? [] });
    }

    if (operation === "get_expense_receipt_url") {
      const expenseItemId = clean(body?.expenseItemId);
      if (!validUuid(expenseItemId)) return await respond({ error: "Dépense invalide." }, 400);
      const { data: item, error: itemError } = await admin
        .from("expense_items")
        .select("id, receipt_path, receipt_name")
        .eq("id", expenseItemId)
        .maybeSingle();
      if (itemError) throw itemError;
      if (!item?.receipt_path) return await respond({ error: "Aucun justificatif." }, 404);
      const { data: signed, error: signedError } = await admin.storage.from("expense-receipts").createSignedUrl(item.receipt_path, 300);
      if (signedError) throw signedError;
      return await respond({ url: signed.signedUrl, expiresIn: 300, fileName: item.receipt_name });
    }

    if (operation === "review_expense_period") {
      const periodId = clean(body?.periodId);
      const action = clean(body?.action);
      const reason = clean(body?.reason) || null;
      const payrollReference = clean(body?.payrollReference) || null;
      if (!validUuid(periodId) || !["request_correction", "validate", "close"].includes(action)) {
        return await respond({ error: "Décision invalide." }, 400);
      }
      if (action === "request_correction" && !reason) return await respond({ error: "Le motif de correction est obligatoire." }, 400);
      if (action === "close" && !payrollReference) return await respond({ error: "La référence de paie est obligatoire." }, 400);
      const { data: period, error: periodError } = await admin.from("expense_periods").select("id, status").eq("id", periodId).maybeSingle();
      if (periodError) throw periodError;
      if (!period) return await respond({ error: "Période introuvable." }, 404);
      const expectedStatus = action === "close" ? "validated" : "submitted";
      if (period.status !== expectedStatus) return await respond({ error: `La période doit être au statut ${expectedStatus}.` }, 409);
      const nextStatus = action === "request_correction" ? "correction_required" : action === "validate" ? "validated" : "closed";
      const updatePayload: Record<string, unknown> = { status: nextStatus };
      if (reason) updatePayload.correction_reason = reason;
      if (payrollReference) updatePayload.payroll_reference = payrollReference;
      const { error: updateError } = await admin.from("expense_periods").update(updatePayload).eq("id", periodId);
      if (updateError) throw updateError;
      const { data: latestHistory } = await admin
        .from("expense_period_history")
        .select("id")
        .eq("period_id", periodId)
        .eq("to_status", nextStatus)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestHistory?.id) {
        await admin.from("expense_period_history").update({ actor_source: "app_agence", reason }).eq("id", latestHistory.id);
      }
      return await respond({ ok: true, status: nextStatus });
    }

    if (operation === "add_expense_adjustment") {
      const periodId = clean(body?.periodId);
      const expenseItemId = clean(body?.expenseItemId) || null;
      const tripId = clean(body?.tripId) || null;
      const reason = clean(body?.reason);
      const amountDelta = numberOrNull(body?.amountDelta) ?? 0;
      const kilometersDelta = numberOrNull(body?.kilometersDelta) ?? 0;
      if (!validUuid(periodId) || (expenseItemId && !validUuid(expenseItemId)) || (tripId && !validUuid(tripId))) {
        return await respond({ error: "Référence de correction invalide." }, 400);
      }
      if (reason.length < 5 || (amountDelta === 0 && kilometersDelta === 0)) {
        return await respond({ error: "Un motif et un écart non nul sont obligatoires." }, 400);
      }
      const { data: period, error: periodError } = await admin.from("expense_periods").select("id, status").eq("id", periodId).maybeSingle();
      if (periodError) throw periodError;
      if (!period) return await respond({ error: "Période introuvable." }, 404);
      if (period.status !== "closed") return await respond({ error: "Les ajustements administratifs sont réservés aux périodes intégrées en paie." }, 409);
      const { data: adjustment, error: adjustmentError } = await admin
        .from("expense_adjustments")
        .insert({
          period_id: periodId,
          expense_item_id: expenseItemId,
          trip_id: tripId,
          amount_delta: amountDelta,
          kilometers_delta: kilometersDelta,
          reason,
          actor_id: null,
          actor_source: "app_agence",
        })
        .select("id")
        .single();
      if (adjustmentError) throw adjustmentError;
      return await respond({ ok: true, adjustmentId: adjustment.id });
    }

    if (operation === "manage_crm_user") {
      const action = clean(body?.action);
      if (action === "list") {
        const [{ data: authData, error: authError }, { data: profiles, error: profilesError }] = await Promise.all([admin.auth.admin.listUsers({ page: 1, perPage: 1000 }), admin.from("profiles").select("id, prenom, nom, role, actif")]);
        if (authError || profilesError) throw authError ?? profilesError;
        const profileById = new Map((profiles ?? []).map((profile) => [profile.id, profile]));
        return await respond({ users: (authData.users ?? []).map((user) => ({ ...profileById.get(user.id), id: user.id, email: user.email ?? "" })).filter((user) => user.nom) });
      }
      const prenom = clean(body?.prenom);
      const nom = clean(body?.nom);
      const role = body?.role === "admin" ? "admin" : "commercial";
      const actif = body?.actif !== false;
      if (action === "create") {
        const email = clean(body?.email).toLowerCase();
        const password = clean(body?.password);
        if (!email || !prenom || !nom || password.length < 8) return await respond({ error: "Informations utilisateur invalides." }, 400);
        const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { prenom, nom, role, source: "adaptel-agence" }, app_metadata: { role } });
        if (error || !data.user) return await respond({ error: error?.message ?? "Création impossible." }, 400);
        const { error: profileError } = await admin.from("profiles").update({ prenom, nom, role, actif }).eq("id", data.user.id);
        if (profileError) { await admin.auth.admin.deleteUser(data.user.id); throw profileError; }
        if (!actif) await admin.auth.admin.updateUserById(data.user.id, { ban_duration: "876000h" });
        return await respond({ userId: data.user.id });
      }
      if (action === "update") {
        const id = clean(body?.id);
        if (!id || !prenom || !nom) return await respond({ error: "Informations utilisateur invalides." }, 400);
        const { error: profileError } = await admin.from("profiles").update({ prenom, nom, role, actif }).eq("id", id);
        if (profileError) throw profileError;
        const { error: authError } = await admin.auth.admin.updateUserById(id, { app_metadata: { role }, user_metadata: { prenom, nom, role, source: "adaptel-agence" }, ban_duration: actif ? "none" : "876000h" });
        if (authError) throw authError;
        return await respond({ ok: true });
      }
    }

    return await respond({ error: "Opération inconnue." }, 400);
  } catch (error) {
    return await respond({ error: error instanceof Error ? error.message : "Erreur serveur inattendue." }, 500);
  }
});
