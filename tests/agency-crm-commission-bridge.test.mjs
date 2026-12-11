import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { CRM_APP_OPERATIONS, DEFAULT_CRM_ORIGIN, privateJson } from "../supabase/functions/_shared/crm-app-auth.ts";

const source = readFileSync(new URL("../supabase/functions/agency-crm-bridge/index.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source.replace(/^import .*;$/gm, ""), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
});
const id = "00000000-0000-4000-8000-000000000221";
const actor = { agencyUserId: "00000000-0000-4000-8000-000000000222", prenom: "Direction", nom: "Recette" };
const periodCode = "2026-12";
const declaredAt = "2026-12-01T10:00:00Z";

async function call(operation, fields = {}, withSecret = true, options = {}) {
  let handler;
  const calls = [];
  const objective = { period_code: periodCode, objectif_ca: 1000, objectif_marge: 250, updated_at: declaredAt };
  runInNewContext(outputText, {
    CRM_APP_OPERATIONS, DEFAULT_CRM_ORIGIN, privateJson,
    crmAppAccess: async () => privateJson({ url: "https://crm.example.test/auth#crm_ticket=fixture" }),
    Deno: { env: { get: () => "test-secret" }, serve: (callback) => { handler = callback; } },
    createClient: () => ({
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: options.rpcData ?? { primeStatus: "validee", decidedAt: declaredAt }, error: options.rpcError ?? null };
      },
      from(table) {
        let data = {
          agency_bridge_journal: { id },
          objectifs_financiers_agence: objective,
          objectifs_actions: [{ action_type: "visite", objectif: 4 }, { action_type: "visite", objectif: 2 }],
          previsions_clients: [{ id, client: { agency_client_id: id, nom: "Client recette" }, chiffre_affaires_estime_planning: 0, planning_synced_at: declaredAt }],
          actions: options.events ?? [],
          parametrages: [{ id, categorie: "activite", valeur: "Hôtel" }],
          establishments: options.establishment ?? [{ id, nom: "Client recette", client_triggered_by: id, prime_declared_at: declaredAt, client_conversion_history: [] }],
          performances_clients: options.performances ?? [{
            period_code: "2026-10", etablissement_id: id, chiffre_affaires: 10, marge: 4,
            prime_taux: 0, prime_montant: 0, prime_beneficiaire_id: null, user_id: id,
            establishment: { nom: "Client recette" }, commercial: { prenom: "Benoit", nom: "PELISSON" }, beneficiary: null,
          }],
        }[table];
        const query = { then: (resolve, reject) => Promise.resolve({ data, error: null }).then(resolve, reject) };
        for (const method of ["select", "eq", "in", "not", "or", "gte", "lte", "range", "order", "maybeSingle", "single", "update", "insert", "upsert"]) {
          query[method] = (...args) => { calls.push({ table, method, args }); return query; };
        }
        if (table === "actions") {
          query.gte = query.lte = () => query;
          query.range = (from, to) => {
            calls.push({ table, method: "range", args: [from, to] });
            data = (options.events ?? []).slice(from, to + 1);
            return query;
          };
        }
        return query;
      },
    }),
    Request, Response, TextEncoder,
  });
  const result = await handler(new Request("http://localhost", {
    method: "POST", headers: withSecret ? { "x-adaptel-sync-secret": "test-secret" } : {},
    body: JSON.stringify({ requestId: id, actor, operation, periodCode, ...fields }),
  }));
  return { status: result.status, body: await result.json(), calls };
}

test("les nouvelles opérations du pont sont interdites sans secret et n’écrivent rien", async () => {
  for (const operation of ["get_crm_agency_objective", "set_crm_agency_objective", "get_crm_action_objectives", "set_crm_action_objectives", "list_pending_crm_commissions", "review_crm_commission", "list_commission_details", "list_crm_planning_estimates", "update_crm_erp_code", "create_crm_establishment_from_agency", "set_crm_commercial", "list_crm_duplicates", "merge_crm_establishments", "list_crm_reference_values", "update_crm_establishment_profile", ...CRM_APP_OPERATIONS]) {
    const result = await call(operation, {}, false);
    assert.equal(result.status, 401);
    assert.equal(result.calls.length, 0);
  }
});

test("les nouvelles réponses de connexion ne sont jamais mises dans le journal du pont", async () => {
  const result = await call("create_crm_login_ticket");
  assert.equal(result.status, 200);
  assert.deepEqual(result.calls, []);
});

test("la lecture du planning conserve les montants synchronisés sans écriture métier", async () => {
  const result = await call("list_crm_planning_estimates");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { periodCode, estimates: [{
    agencyClientId: id, nom: "Client recette", chiffre_affaires_estime_planning: 0, planning_synced_at: declaredAt,
  }] });
  const calls = result.calls.filter((item) => item.table === "previsions_clients");
  assert.ok(calls.some((item) => item.method === "not" && item.args[0] === "planning_synced_at"));
  assert.ok(calls.some((item) => item.method === "eq" && item.args[1] === periodCode));
  assert.ok(!calls.some((item) => ["upsert", "insert", "update"].includes(item.method)));
  const invalid = await call("list_crm_planning_estimates", { periodCode: "2026-13" });
  assert.equal(invalid.status, 400);
  assert.ok(!invalid.calls.some((item) => item.table === "previsions_clients"));
});

test("l’objectif agence est lu et écrit indépendamment des objectifs commerciaux", async () => {
  const get = await call("get_crm_agency_objective");
  assert.equal(get.body.objective.objectiveRevenue, 1000);
  const set = await call("set_crm_agency_objective", { objectiveRevenue: 1000, objectiveMargin: 250 });
  assert.equal(set.status, 200);
  assert.equal(set.calls.find((item) => item.method === "upsert").table, "objectifs_financiers_agence");
});

test("le pont lit la cible récente et valide les quatre entiers avant l’écriture", async () => {
  const get = await call("get_crm_action_objectives", { userId: id });
  assert.deepEqual(get.body.activityObjectives, { visite: 4, phoning: null, mailing: null, rdv: null });
  for (const visite of [1.5, "1", null, -1]) {
    const result = await call("set_crm_action_objectives", { userId: id, activityObjectives: { visite, phoning: 1, mailing: 1, rdv: 1 } });
    assert.equal(result.status, 400);
    assert.ok(!result.calls.some((item) => item.name));
  }
  const set = await call("set_crm_action_objectives", { userId: id, activityObjectives: { visite: 0, phoning: 2, mailing: 3, rdv: 4 } });
  assert.equal(set.calls.find((item) => item.name === "save_crm_action_objectives").args.p_visite, 0);
});

test("la décision est liée à la déclaration et à l’auteur agence sans accepter une date d’approbation du client", async () => {
  const queue = await call("list_pending_crm_commissions");
  assert.equal(queue.body.clients[0].declaredAt, declaredAt);
  const result = await call("review_crm_commission", { establishmentId: id, declaredAt, decision: "validee", decidedAt: "2000-01-01" });
  assert.equal(result.status, 200);
  const decision = result.calls.find((item) => item.name === "review_crm_commission_client").args;
  assert.equal(decision.p_declared_at, declaredAt);
  assert.equal(decision.p_actor_id, actor.agencyUserId);
  assert.equal(decision.p_actor_name, "Direction Recette");
  assert.ok(!Object.hasOwn(decision, "p_decided_at"));
});

test("le pont accepte le planning d’un client Agence et refuse une fiche non attribuée", async () => {
  const fields = { agencyClientId: id, estimatedRevenue: 120 };
  const accepted = await call("sync_planning_estimates", fields, true, { establishment: { id, commercial_id: null, is_agency: true } });
  assert.equal(accepted.body.successCount, 1);
  assert.equal(accepted.calls.find((item) => item.method === "upsert").args[0].user_id, null);
  const refused = await call("sync_planning_estimates", fields, true, { establishment: { id, commercial_id: null, is_agency: false } });
  assert.equal(refused.body.successCount, 0);
  assert.ok(!refused.calls.some((item) => item.method === "upsert"));
});

test("les mutations du portefeuille requièrent un auteur et transmettent les conflits", async () => {
  const fields = { establishmentId: id, erpClientCode: "3100747" };
  const missingActor = await call("update_crm_erp_code", { ...fields, actor: { agencyUserId: actor.agencyUserId } });
  assert.equal(missingActor.status, 400);
  assert.ok(!missingActor.calls.some((item) => item.name));
  const duplicate = await call("update_crm_erp_code", fields, true, { rpcError: { code: "23505" } });
  assert.equal(duplicate.status, 409);
  const mutation = duplicate.calls.find((item) => item.name === "crm_manage_linked_establishment");
  assert.equal(mutation.args.p_request_id, id);
  assert.equal(mutation.args.p_payload.erpClientCode, fields.erpClientCode);
});

test("l’agenda pagine au-delà de 5000 actions et conserve la forme des événements", async () => {
  const events = Array.from({ length: 5301 }, (_, index) => ({
    id: String(index), date_action: "2026-01-01", type: "visite", statut_action: "effectue",
    user_id: id, client: { nom: "Fiche recette" }, commercial: { prenom: "Direction", nom: "Recette" },
  }));
  const result = await call("list_crm_agenda", { from: "2026-01-01", to: "2026-12-31", userId: id }, true, { events });
  assert.equal(result.status, 200);
  assert.equal(result.body.events.length, events.length);
  assert.deepEqual(result.body.events.at(-1), { id: "5300", date: "2026-01-01", type: "visite", statut: "effectue",
    etablissement: "Fiche recette", commercialId: id, commercialNom: "Direction Recette" });
  assert.ok(!result.calls.some((item) => item.method === "in"));
  assert.equal(result.calls.filter((item) => item.table === "actions" && item.method === "range").length, 6);
});

test("la recherche du pont délègue sa pertinence à SQL et conserve le format historique", async () => {
  const search = "hotel saint genis";
  const result = await call("list_linkable_crm_prospects", { search }, true, {
    rpcData: [{ id, nom: "Hôtel Saint-Genis", acte: false, is_agency: false }],
  });
  assert.equal(result.body.prospects[0].nom, "Hôtel Saint-Genis");
  assert.deepEqual(Object.keys(result.body.prospects[0]), ["id", "nom"]);
  const lookup = result.calls.find((item) => item.name === "search_crm_establishments");
  assert.equal(lookup.args.p_query, search);
  assert.equal(lookup.args.p_linkable, true);
});

test("le pont expose les références et les fiches liées à compléter", async () => {
  const references = await call("list_crm_reference_values");
  assert.deepEqual(references.body, { activities: [{ id, valeur: "Hôtel" }], sectors: [], groups: [] });
  const result = await call("list_linked_clients", { incompleteOnly: true }, true, {
    establishment: [{ id, activite_id: null, secteur_id: id }],
  });
  assert.equal(result.body.clients[0].needs_profile_completion, true);
  assert.ok(result.calls.some((item) => item.method === "or" && item.args[0] === "activite_id.is.null,secteur_id.is.null"));
});

test("le pont refuse une fusion sans confirmation et traduit un conflit métier", async () => {
  const fields = { keepId: id, absorbId: actor.agencyUserId };
  const withoutConfirmation = await call("merge_crm_establishments", fields);
  assert.equal(withoutConfirmation.status, 400);
  assert.ok(!withoutConfirmation.calls.some((item) => item.name));
  const result = await call("merge_crm_establishments", { ...fields, confirmed: true }, true, {
    rpcError: { code: "P0004", message: "Client agence différent" },
  });
  assert.equal(result.status, 409);
  assert.equal(result.calls.find((item) => item.name === "merge_crm_establishments").args.p_keep_id, id);
});

test("le détail des primes est une lecture par année, commercial et client", async () => {
  const invalid = await call("list_commission_details", { year: 2019 });
  assert.equal(invalid.status, 400);
  assert.ok(!invalid.calls.some((item) => item.table === "performances_clients"));
  const result = await call("list_commission_details", { year: 2026 });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.details[0], {
    periodCode: "2026-10", establishmentId: id, client: "Client recette",
    commercialId: id, commercial: "Benoit PELISSON", beneficiaryId: null, beneficiary: null, rate: 0, amount: 0,
  });
  const reads = result.calls.filter((item) => item.table === "performances_clients");
  assert.ok(reads.some((item) => item.method === "eq" && item.args[0] === "statut_cloture" && item.args[1] === "confirme"));
  assert.ok(reads.some((item) => item.method === "gte" && item.args[1] === "2026-01"));
  assert.ok(reads.some((item) => item.method === "lte" && item.args[1] === "2026-12"));
  assert.ok(!reads.some((item) => ["insert", "update", "upsert"].includes(item.method)));
});
