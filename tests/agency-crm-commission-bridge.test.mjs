import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../supabase/functions/agency-crm-bridge/index.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source.replace(/^import .*;$/m, ""), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
});
const id = "00000000-0000-4000-8000-000000000221";
const actor = { agencyUserId: "00000000-0000-4000-8000-000000000222", prenom: "Direction", nom: "Recette" };
const periodCode = "2026-12";
const declaredAt = "2026-12-01T10:00:00Z";

async function call(operation, fields = {}, withSecret = true) {
  let handler;
  const calls = [];
  const objective = { period_code: periodCode, objectif_ca: 1000, objectif_marge: 250, updated_at: declaredAt };
  runInNewContext(outputText, {
    Deno: { env: { get: () => "test-secret" }, serve: (callback) => { handler = callback; } },
    createClient: () => ({
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: { primeStatus: "validee", decidedAt: declaredAt }, error: null };
      },
      from(table) {
        const data = {
          agency_bridge_journal: { id },
          objectifs_financiers_agence: objective,
          objectifs_actions: [{ action_type: "visite", objectif: 4 }, { action_type: "visite", objectif: 2 }],
          previsions_clients: [{ id, client: { agency_client_id: id, nom: "Client recette" }, chiffre_affaires_estime_planning: 0, planning_synced_at: declaredAt }],
          establishments: [{ id, nom: "Client recette", client_triggered_by: id, prime_declared_at: declaredAt, client_conversion_history: [] }],
        }[table];
        const query = { then: (resolve, reject) => Promise.resolve({ data, error: null }).then(resolve, reject) };
        for (const method of ["select", "eq", "in", "not", "range", "order", "maybeSingle", "single", "update", "insert", "upsert"]) {
          query[method] = (...args) => { calls.push({ table, method, args }); return query; };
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
  for (const operation of ["get_crm_agency_objective", "set_crm_agency_objective", "get_crm_action_objectives", "set_crm_action_objectives", "list_pending_crm_commissions", "review_crm_commission", "list_crm_planning_estimates"]) {
    const result = await call(operation, {}, false);
    assert.equal(result.status, 401);
    assert.equal(result.calls.length, 0);
  }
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
