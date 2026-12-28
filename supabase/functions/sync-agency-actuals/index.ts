// @ts-nocheck
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

const clean = (value: unknown) => String(value ?? "").trim();
const secureEqual = (left: string, right: string) => {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
};
const validPeriod = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const validUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const periodIndex = (periodCode: string) => {
  const [year, month] = periodCode.split("-").map(Number);
  return year * 12 + month;
};
const nextPeriodStart = (periodCode: string) => {
  const [year, month] = periodCode.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString();
};
const chunk = <T>(items: T[], size: number) => {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const agencySecret = Deno.env.get("AGENCY_CRM_SYNC_SECRET");
    const agencyUrl = Deno.env.get("AGENCY_CRM_BRIDGE_URL")
      ?? "https://nocqkcbghkwscizxryum.supabase.co/functions/v1/crm-agence-entrant";
    const authorization = request.headers.get("Authorization");
    const cronSecret = Deno.env.get("SYNC_AGENCY_ACTUALS_CRON_SECRET") ?? "";
    const providedCronSecret = request.headers.get("x-adaptel-cron-secret") ?? "";
    const isScheduled = !!cronSecret && !!providedCronSecret && secureEqual(cronSecret, providedCronSecret);
    const body = await request.json();
    const operation = clean(body?.operation) || "sync_actuals";

    if (!supabaseUrl || !anonKey || !serviceRoleKey || !agencySecret) {
      return json({ error: "Synchronisation agence non configurée." }, 503);
    }
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    let caller = null;
    let callerClient = null;
    let profile = { id: null, prenom: "Synchronisation", nom: "quotidienne", role: "admin", actif: true };
    if (isScheduled) {
      if (operation !== "sync_actuals") return json({ error: "Le jeton planifié ne permet que la synchronisation des réels." }, 403);
    } else {
      if (!authorization) return json({ error: "Session absente." }, 401);
      callerClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authorization } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const accessToken = authorization.replace(/^Bearer\s+/i, "");
      const { data: { user }, error: callerError } = await callerClient.auth.getUser(accessToken);
      if (callerError || !user) return json({ error: "Session invalide." }, 401);
      caller = user;
      const { data: callerProfile, error: profileError } = await admin
        .from("profiles")
        .select("id, prenom, nom, role, actif")
        .eq("id", caller.id)
        .maybeSingle();
      if (profileError) throw profileError;
      profile = callerProfile;
    }
    if (!profile?.actif) return json({ error: "Compte CRM inactif." }, 403);
    if (operation === "sync_actuals" && profile.role !== "admin") {
      return json({ error: "Synchronisation réservée à un administrateur actif." }, 403);
    }

    const callAgency = async (agencyOperation: string, payload: Record<string, unknown>) => {
      const requestId = crypto.randomUUID();
      const actorName = `${profile.prenom ?? ""} ${profile.nom ?? ""}`.trim() || null;
      const { data: journal, error: journalError } = await admin
        .from("agency_bridge_journal")
        .insert({ request_id: requestId, direction: "crm_vers_agence", operation: agencyOperation, actor_name: actorName })
        .select("id")
        .single();
      if (journalError) throw journalError;
      try {
        const response = await fetch(agencyUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-adaptel-sync-secret": agencySecret },
          body: JSON.stringify({ operation: agencyOperation, requestId, ...payload }),
        });
        const responseBody = await response.json().catch(() => ({ error: "Réponse agence illisible." }));
        await admin.from("agency_bridge_journal").update({
          status: response.ok ? "success" : "error",
          response_status: response.status,
          response_body: responseBody,
          error_message: response.ok ? null : clean(responseBody?.error) || "Erreur agence.",
          completed_at: new Date().toISOString(),
        }).eq("id", journal.id);
        return { ok: response.ok, status: response.status, body: responseBody };
      } catch (error) {
        await admin.from("agency_bridge_journal").update({
          status: "error",
          error_message: error instanceof Error ? error.message : "Erreur réseau agence.",
          completed_at: new Date().toISOString(),
        }).eq("id", journal.id);
        throw error;
      }
    };

    if (operation === "search_agency_clients") {
      const q = clean(body?.q).slice(0, 100);
      if (q.length < 2) return json({ error: "Saisissez au moins deux caractères." }, 400);
      const agencyResponse = await callAgency("search_agency_clients", { q });
      if (!agencyResponse.ok) return json({ error: agencyResponse.body?.error ?? "Recherche agence impossible." }, agencyResponse.status);
      return json({ clients: Array.isArray(agencyResponse.body?.clients) ? agencyResponse.body.clients : [] });
    }

    // Suivi des conventions : l'agence renvoie l'état des dossiers, le CRM ne garde que les fiches visibles par l'appelant.
    if (operation === "list_conventions") {
      const establishmentId = clean(body?.establishmentId);
      if (establishmentId && !validUuid(establishmentId)) return json({ error: "Fiche CRM invalide." }, 400);
      const agencyResponse = await callAgency("list_conventions", {});
      if (!agencyResponse.ok) return json({ error: agencyResponse.body?.error ?? "Suivi des conventions indisponible." }, agencyResponse.status);
      const conventions = Array.isArray(agencyResponse.body?.conventions) ? agencyResponse.body.conventions : [];
      const visible = [];
      const collect = async (column: string, values: string[]) => {
        for (const ids of chunk([...new Set(values.filter(validUuid))], 100)) {
          let query = callerClient.from("establishments").select("id, nom, commercial_id, agency_client_id").in(column, ids);
          if (establishmentId) query = query.eq("id", establishmentId);
          const { data, error } = await query;
          if (error) throw error;
          visible.push(...(data ?? []));
        }
      };
      await collect("id", conventions.map((item) => clean(item?.crmEstablishmentId)));
      await collect("agency_client_id", conventions.map((item) => clean(item?.agencyClientId)));
      const byId = new Map(visible.map((item) => [item.id, item]));
      const byAgencyId = new Map(visible.filter((item) => item.agency_client_id).map((item) => [item.agency_client_id, item]));
      return json({ conventions: conventions.flatMap((item) => {
        const establishment = byId.get(item.crmEstablishmentId) ?? byAgencyId.get(item.agencyClientId);
        return establishment
          ? [{ ...item, establishmentId: establishment.id, establishmentName: establishment.nom, commercialId: establishment.commercial_id }]
          : [];
      }) });
    }

    if (operation === "link_agency_client") {
      const establishmentId = clean(body?.establishmentId);
      const agencyClientId = clean(body?.agencyClientId);
      const erpClientCode = clean(body?.erpClientCode);
      if (!validUuid(establishmentId) || !validUuid(agencyClientId) || !/^[A-Za-z0-9._-]{1,40}$/.test(erpClientCode)) return json({ error: "Client CRM et client agence obligatoires." }, 400);
      const { data: establishment, error: establishmentError } = await admin
        .from("establishments")
        .select("id, statut, commercial_id, agency_client_id, erp_client_code")
        .eq("id", establishmentId)
        .maybeSingle();
      if (establishmentError || !establishment) return json({ error: "Fiche CRM introuvable." }, 404);
      if (profile.role !== "admin" && establishment.commercial_id !== caller?.id) return json({ error: "Cette fiche n'est pas dans votre portefeuille." }, 403);
      if (establishment.statut !== "client") return json({ error: "Passez d'abord la fiche en client actuel." }, 409);
      if (establishment.agency_client_id && establishment.agency_client_id !== agencyClientId) return json({ error: "Cette fiche est déjà rapprochée." }, 409);
      if (establishment.erp_client_code && establishment.erp_client_code !== erpClientCode) return json({ error: "Cette fiche possède déjà un autre matricule ERP." }, 409);

      const agencyResponse = await callAgency("search_agency_clients", { q: erpClientCode });
      if (!agencyResponse.ok) return json({ error: agencyResponse.body?.error ?? "Vérification agence impossible." }, agencyResponse.status);
      const trustedClient = (agencyResponse.body?.clients ?? []).find((client) => clean(client?.agencyClientId) === agencyClientId && clean(client?.erpClientCode) === erpClientCode);
      if (!trustedClient) return json({ error: "Le client agence sélectionné n'a pas pu être confirmé." }, 409);
      const findLinkConflict = async () => {
        const erpPattern = erpClientCode.replaceAll("_", "\\_");
        const { data, error } = await admin.from("establishments").select("id, agency_client_id")
          .or(`agency_client_id.eq.${agencyClientId},erp_client_code.ilike.${erpPattern}`)
          .neq("id", establishmentId).limit(2);
        if (error) throw error;
        return data?.find((item) => item.agency_client_id === agencyClientId) ?? data?.[0] ?? null;
      };
      const rejectLinkConflict = async (conflict) => {
        const { data: visible } = await callerClient.from("establishments").select("id, nom").eq("id", conflict.id).maybeSingle();
        return json({
          error: conflict.agency_client_id === agencyClientId
            ? "Ce client agence est déjà lié à une autre fiche CRM."
            : "Ce matricule ERP est déjà utilisé par une autre fiche CRM.",
          ...(visible ? { conflictingEstablishment: visible } : {}),
        }, 409);
      };
      const conflict = await findLinkConflict();
      if (conflict) return await rejectLinkConflict(conflict);
      let linkQuery = admin.from("establishments").update({
        agency_client_id: agencyClientId,
        erp_client_code: erpClientCode,
        siret: clean(trustedClient?.siret) || null,
      }).eq("id", establishmentId).eq("statut", "client");
      if (profile.role !== "admin") linkQuery = linkQuery.eq("commercial_id", caller.id);
      linkQuery = establishment.agency_client_id
        ? linkQuery.eq("agency_client_id", agencyClientId) : linkQuery.is("agency_client_id", null);
      linkQuery = establishment.erp_client_code
        ? linkQuery.eq("erp_client_code", erpClientCode) : linkQuery.is("erp_client_code", null);
      const { data: linked, error: linkError } = await linkQuery
        .select("id, agency_client_id, erp_client_code, siret, commercial_id, client_triggered_by, client_triggered_at").maybeSingle();
      if (linkError?.code === "23505") {
        const concurrentConflict = await findLinkConflict();
        if (concurrentConflict) return await rejectLinkConflict(concurrentConflict);
        return json({ error: "Un matricule ERP ou SIRET est déjà utilisé par une autre fiche CRM." }, 409);
      }
      if (linkError || !linked) return json({ error: "La fiche ou son attribution a changé. Rechargez-la puis réessayez." }, 409);
      return json({ client: linked });
    }

    if (operation === "link_former_client_by_erp_code") {
      if (profile.role !== "admin") return json({ error: "Rapprochement réservé à un administrateur." }, 403);
      const erpClientCode = clean(body?.erpClientCode);
      const establishmentId = clean(body?.establishmentId);
      const requestedName = clean(body?.nom);
      if (!/^[A-Za-z0-9._-]{1,40}$/.test(erpClientCode)) return json({ error: "Matricule ERP invalide." }, 400);
      if (establishmentId && !validUuid(establishmentId)) return json({ error: "Fiche CRM invalide." }, 400);
      const agencyResponse = await callAgency("resolve_agency_client_by_erp_code", { erpClientCode });
      if (!agencyResponse.ok) return json({ error: agencyResponse.body?.error ?? "Résolution agence impossible." }, agencyResponse.status);
      const resolved = agencyResponse.body?.client ?? agencyResponse.body;
      const agencyClientId = clean(resolved?.agencyClientId);
      const officialCode = clean(resolved?.erpClientCode);
      const officialName = clean(resolved?.nom) || requestedName;
      const siret = clean(resolved?.siret);
      if (!validUuid(agencyClientId) || officialCode !== erpClientCode || !officialName) {
        return json({ error: "L'agence n'a pas confirmé ce matricule." }, 409);
      }
      const { data: conflicts, error: conflictError } = await admin.from("establishments")
        .select("id, nom, agency_client_id, erp_client_code")
        .or(`agency_client_id.eq.${agencyClientId},erp_client_code.eq.${erpClientCode}`);
      if (conflictError) throw conflictError;
      const foreignConflict = (conflicts ?? []).find((item) => item.id !== establishmentId);
      if (foreignConflict) {
        return json({ error: "Ce matricule ou ce client agence est déjà relié à une autre fiche.", conflictingEstablishment: { id: foreignConflict.id, nom: foreignConflict.nom } }, 409);
      }
      if (establishmentId) {
        const { data: linked, error: linkError } = await admin.from("establishments").update({
          agency_client_id: agencyClientId,
          erp_client_code: erpClientCode,
          ...(siret ? { siret } : {}),
        }).eq("id", establishmentId).is("agency_client_id", null).select("id, nom, statut, agency_client_id, erp_client_code").maybeSingle();
        if (linkError) throw linkError;
        if (!linked) return json({ error: "La fiche CRM est introuvable ou déjà reliée." }, 409);
        return json({ client: linked });
      }
      const { data: created, error: createError } = await admin.from("establishments").insert({
        nom: officialName,
        statut: "ancien_client",
        actif: true,
        is_agency: false,
        commercial_id: null,
      }).select("id").single();
      if (createError) throw createError;
      const { data: linked, error: linkError } = await admin.from("establishments").update({
        agency_client_id: agencyClientId,
        erp_client_code: erpClientCode,
        ...(siret ? { siret } : {}),
      }).eq("id", created.id).is("agency_client_id", null).select("id, nom, statut, agency_client_id, erp_client_code").single();
      if (linkError) throw linkError;
      return json({ client: linked });
    }

    const today = new Date();
    const currentPeriod = today.toISOString().slice(0, 7);
    const previousPeriodDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    const fromPeriod = clean(body?.fromPeriod) || (isScheduled ? previousPeriodDate.toISOString().slice(0, 7) : "");
    const toPeriod = clean(body?.toPeriod) || (isScheduled ? currentPeriod : "");
    if (!validPeriod(fromPeriod) || !validPeriod(toPeriod)) {
      return json({ error: "Période de début et de fin obligatoires." }, 400);
    }
    const periodCount = periodIndex(toPeriod) - periodIndex(fromPeriod) + 1;
    if (periodCount < 1 || periodCount > 36) {
      return json({ error: "La période doit contenir entre 1 et 36 mois." }, 400);
    }

    let linkedQuery = admin
      .from("establishments")
      .select("id, agency_client_id, commercial_id, is_agency")
      .not("agency_client_id", "is", null);
    const requestedAgencyIds = Array.isArray(body?.agencyClientIds)
      ? [...new Set(body.agencyClientIds.map(clean).filter(Boolean))]
      : [];
    if (requestedAgencyIds.length > 500) return json({ error: "500 clients maximum par synchronisation ciblée." }, 400);
    if (requestedAgencyIds.length) linkedQuery = linkedQuery.in("agency_client_id", requestedAgencyIds);

    const pageSize = 1000;
    const links = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await linkedQuery.order("id").range(offset, offset + pageSize - 1);
      if (error) throw error;
      links.push(...(data ?? []));
      if ((data?.length ?? 0) < pageSize) break;
    }
    const linkByAgencyId = new Map(links.map((item) => [item.agency_client_id, item]));
    const assignmentHistoryByEstablishment = new Map();
    for (const establishmentIds of chunk(links.map((link) => link.id), 100)) {
      for (let offset = 0; ; offset += pageSize) {
        const { data: historyRows, error: historyError } = await admin
          .from("establishment_assignment_history")
          .select("etablissement_id, previous_commercial_id, new_commercial_id, previous_is_agency, new_is_agency, changed_at")
          .in("etablissement_id", establishmentIds)
          .order("changed_at").order("id").range(offset, offset + pageSize - 1);
        if (historyError) throw historyError;
        for (const item of historyRows ?? []) {
          const history = assignmentHistoryByEstablishment.get(item.etablissement_id) ?? [];
          history.push({ ...item, changed_at: Date.parse(item.changed_at) });
          assignmentHistoryByEstablishment.set(item.etablissement_id, history);
        }
        if ((historyRows?.length ?? 0) < pageSize) break;
      }
    }
    const assignmentForPeriod = (link, periodCode) => {
      const history = assignmentHistoryByEstablishment.get(link.id) ?? [];
      const periodEnd = Date.parse(nextPeriodStart(periodCode));
      const lastEffective = [...history].reverse().find((item) => item.changed_at < periodEnd);
      if (lastEffective) return { commercialId: lastEffective.new_commercial_id, isAgency: lastEffective.new_is_agency };
      const firstLater = history.find((item) => item.changed_at >= periodEnd);
      return firstLater
        ? { commercialId: firstLater.previous_commercial_id, isAgency: firstLater.previous_is_agency }
        : { commercialId: link.commercial_id, isAgency: link.is_agency };
    };
    const allActuals = [];
    let erpMonths = null;
    let coverageJournal = null;
    const actorName = `${profile.prenom ?? ""} ${profile.nom ?? ""}`.trim() || null;

    const linkedAgencyIds = [...linkByAgencyId.keys()];
    const agencyIdBatches = linkedAgencyIds.length || requestedAgencyIds.length ? chunk(linkedAgencyIds, 500) : [[]];
    for (const [batchIndex, agencyIds] of agencyIdBatches.entries()) {
      const requestId = crypto.randomUUID();
      const { data: journal, error: journalError } = await admin
        .from("agency_bridge_journal")
        .insert({
          request_id: requestId,
          direction: "crm_vers_agence",
          operation: "list_monthly_actuals",
          actor_name: actorName,
        })
        .select("id")
        .single();
      if (journalError) throw journalError;

      let responseStatus = 500;
      let responseBody: any = null;
      try {
        const response = await fetch(agencyUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-adaptel-sync-secret": agencySecret,
          },
          body: JSON.stringify({
            operation: "list_monthly_actuals",
            requestId,
            agencyClientIds: agencyIds,
            ...(batchIndex === 0 && !requestedAgencyIds.length ? { includeErpCoverage: true } : {}),
            fromPeriod,
            toPeriod,
          }),
        });
        responseStatus = response.status;
        responseBody = await response.json().catch(() => ({ error: "Réponse agence illisible." }));
        // Seul le CRM peut marquer une couverture comme conciliée.
        if (responseBody && typeof responseBody === "object") delete responseBody.crmCoverageVerified;
        await admin.from("agency_bridge_journal").update({
          status: response.ok ? "success" : "error",
          response_status: response.status,
          response_body: responseBody,
          error_message: response.ok ? null : clean(responseBody?.error) || "Erreur agence.",
          completed_at: new Date().toISOString(),
        }).eq("id", journal.id);
        if (!response.ok) {
          // Ancien contrat : une demande globale sans aucun UUID est refusée.
          if (!agencyIds.length && response.status === 400 && responseBody?.code === "parametres_invalides") continue;
          return json({ error: responseBody?.error ?? "Lecture agence impossible." }, response.status);
        }
      } catch (error) {
        await admin.from("agency_bridge_journal").update({
          status: "error",
          response_status: responseStatus,
          response_body: responseBody,
          error_message: error instanceof Error ? error.message : "Erreur réseau agence.",
          completed_at: new Date().toISOString(),
        }).eq("id", journal.id);
        throw error;
      }
      if (!Array.isArray(responseBody?.actuals)) {
        throw new Error("La réponse agence ne contient pas la liste des réels attendue.");
      }
      if (batchIndex === 0 && !requestedAgencyIds.length && Object.hasOwn(responseBody, "erpMonths")) {
        if (!Array.isArray(responseBody.erpMonths)) {
          return json({ error: "Couverture ERP agence invalide ; aucune donnée CRM n’a été modifiée." }, 502);
        }
        erpMonths = responseBody.erpMonths;
        coverageJournal = { id: journal.id, responseBody };
      }
      allActuals.push(...responseBody.actuals);
    }

    const rows = [];
    const agencyScopes = new Set();
    let skippedWithoutCommercial = 0;
    let skippedInvalid = 0;
    const receivedKeys = new Set();
    for (const actual of allActuals) {
      const agencyClientId = clean(actual?.agencyClientId);
      const periodCode = clean(actual?.periodCode);
      const revenue = actual?.revenue;
      const marginBeforeCet = actual?.marginBeforeCet;
      const marginAfterCet = actual?.marginAfterCet;
      const hoursBilled = actual?.hoursBilled;
      const confirmedAt = clean(actual?.confirmedAt);
      const link = linkByAgencyId.get(agencyClientId);
      const key = `${agencyClientId}|${periodCode}`;
      // Un avoir Tempo peut donner un CA ou des heures négatifs : on garde le signe de l'export.
      if (!link || receivedKeys.has(key) || !validPeriod(periodCode) || !Number.isFinite(revenue)
        || !Number.isFinite(marginBeforeCet) || !Number.isFinite(marginAfterCet)
        || !Number.isFinite(hoursBilled)
        || !Number.isFinite(Date.parse(confirmedAt))
        || periodCode < fromPeriod || periodCode > toPeriod) {
        skippedInvalid += 1;
        continue;
      }
      receivedKeys.add(key);
      const assignment = assignmentForPeriod(link, periodCode);
      if (assignment.isAgency) agencyScopes.add(`${link.id}|${periodCode}`);
      rows.push({
        user_id: assignment.commercialId,
        etablissement_id: link.id,
        period_code: periodCode,
        chiffre_affaires: revenue,
        marge: marginBeforeCet,
        marge_apres_cet: marginAfterCet,
        heures_facturees: hoursBilled,
        source: "agence",
        agency_client_id: agencyClientId,
        commentaire: "Synchronisé depuis l'app agence",
        statut_cloture: "confirme",
        cloture_at: confirmedAt,
        cloture_by: caller?.id ?? null,
      });
    }

    if (skippedInvalid > 0) {
      return json({
        error: "La réponse agence contient des réels invalides ; aucune donnée CRM n'a été modifiée.",
        skippedInvalid,
      }, 502);
    }

    let coverage = null;
    if (erpMonths !== null) {
      const periods = new Set();
      const distinctKeys = new Set();
      coverage = { erpRows: 0, withoutLink: 0, unrecognizedErp: 0, notTransmitted: 0 };
      for (const month of erpMonths) {
        if (!validPeriod(month?.periodCode) || month.periodCode < fromPeriod || month.periodCode > toPeriod
          || periods.has(month.periodCode) || !Array.isArray(month.confirmedAgencyClientIds)
          || !month.confirmedAgencyClientIds.every((id) => typeof id === "string" && validUuid(id))
          || new Set(month.confirmedAgencyClientIds).size !== month.confirmedAgencyClientIds.length
          || !Number.isSafeInteger(month.unmatchedErpRows) || month.unmatchedErpRows < 0
          || !Number.isFinite(month.revenue) || !Number.isFinite(month.marginBeforeCet)
          || !Number.isFinite(month.marginAfterCet) || !Number.isFinite(month.hoursBilled)) {
          return json({ error: "Couverture ERP agence invalide ; aucune donnée CRM n’a été modifiée." }, 502);
        }
        periods.add(month.periodCode);
        coverage.erpRows += month.confirmedAgencyClientIds.length + month.unmatchedErpRows;
        coverage.unrecognizedErp += month.unmatchedErpRows;
        for (const id of month.confirmedAgencyClientIds) {
          const key = `${id}|${month.periodCode}`;
          distinctKeys.add(key);
          if (!linkByAgencyId.has(id)) coverage.withoutLink++;
          else if (!receivedKeys.has(key)) coverage.notTransmitted++;
        }
      }
      if ([...receivedKeys].some((key) => !distinctKeys.has(key))) {
        return json({ error: "La couverture ERP ne correspond pas aux réels reçus ; aucune donnée CRM n’a été modifiée." }, 502);
      }
    }

    // Une réattribution ne doit jamais dupliquer ni déplacer rétroactivement un
    // mois déjà clôturé. Une ligne agence existante conserve donc son user_id ;
    // seules les nouvelles périodes prennent le commercial actuellement attribué.
    const existingByKey = new Map();
    const receivedEstablishments = new Set(rows.map((row) => row.etablissement_id));
    const synchronizedPeriods = new Set();
    for (let offset = 0; rows.length > 0; offset += pageSize) {
      const { data: existingRows, error: existingError } = await admin
        .from("performances_clients")
        .select("id, user_id, etablissement_id, agency_client_id, period_code, source, chiffre_affaires, marge, marge_apres_cet, heures_facturees, statut_cloture, cloture_at")
        .gte("period_code", fromPeriod)
        .lte("period_code", toPeriod)
        .order("id", { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (existingError) throw existingError;
      for (const existing of existingRows ?? []) {
        if (existing.source === "agence" && existing.statut_cloture === "confirme") {
          synchronizedPeriods.add(existing.period_code);
        }
        if (!receivedEstablishments.has(existing.etablissement_id)) continue;
        const key = `${existing.etablissement_id}|${existing.period_code}`;
        if (existingByKey.has(key)) {
          return json({ error: "Plusieurs résultats CRM existent pour un même client et un même mois ; synchronisation annulée." }, 409);
        }
        existingByKey.set(key, existing);
      }
      if ((existingRows?.length ?? 0) < pageSize) break;
    }

    const updates = [];
    const inserts = [];
    let unchangedActuals = 0;
    let skippedManual = 0;
    let unassignedActuals = 0;
    for (const row of rows) {
      const existing = existingByKey.get(`${row.etablissement_id}|${row.period_code}`);
      if (!existing) {
        // Un mois sans commercial reste dans le CA. Il n'est attribué à personne
        // et ne crée pas de prime, même si un commercial est nommé plus tard.
        const withoutCommercial = !row.user_id && !agencyScopes.has(`${row.etablissement_id}|${row.period_code}`);
        if (withoutCommercial) unassignedActuals++;
        inserts.push(synchronizedPeriods.has(row.period_code) || withoutCommercial
          ? { ...row, prime_montant: 0, prime_taux: 0 } : row);
        continue;
      }
      if (existing.source !== "agence") {
        skippedManual++;
        continue;
      }
      const sameAmounts = Number(existing.chiffre_affaires) === row.chiffre_affaires
        && Number(existing.marge) === row.marge
        && existing.marge_apres_cet != null && Number(existing.marge_apres_cet) === row.marge_apres_cet
        && existing.heures_facturees != null && Number(existing.heures_facturees) === row.heures_facturees;
      const incomingConfirmation = new Date(row.cloture_at).getTime();
      const existingConfirmation = existing.cloture_at ? new Date(existing.cloture_at).getTime() : 0;
      if (existing.statut_cloture === "confirme" && (sameAmounts || incomingConfirmation <= existingConfirmation)) {
        unchangedActuals += 1;
        continue;
      }
      updates.push({ ...row, id: existing.id, user_id: existing.user_id });
    }

    for (const rowBatch of chunk(updates, 500)) {
      const { error: updateError } = await admin
        .from("performances_clients")
        .upsert(rowBatch, { onConflict: "id" });
      if (updateError) throw updateError;
    }

    for (const rowBatch of chunk(inserts, 500)) {
      const { error: insertError } = await admin
        .from("performances_clients")
        .insert(rowBatch);
      if (insertError) throw insertError;
    }

    if (coverageJournal && coverage) {
      const { error } = await admin.from("agency_bridge_journal").update({
        response_body: { ...coverageJournal.responseBody, crmCoverageVerified: true },
      }).eq("id", coverageJournal.id);
      if (error) return json({ error: "Réels traités, mais la couverture ERP n’a pas pu être enregistrée." }, 500);
    }

    return json({
      ok: true,
      linkedClients: links.length,
      receivedActuals: receivedKeys.size,
      erpCoverage: coverage,
      importedActuals: inserts.length + updates.length,
      insertedActuals: inserts.length,
      updatedActuals: updates.length,
      unchangedActuals,
      skippedWithoutCommercial,
      unassignedActuals,
      skippedManual,
      skippedInvalid,
      fromPeriod,
      toPeriod,
    });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Erreur serveur inattendue." }, 500);
  }
});
