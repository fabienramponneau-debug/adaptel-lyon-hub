import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../supabase/functions/sync-agency-actuals/index.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source.replace(/^import .*;$/m, ""), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
});
const valid = {
  agencyClientId: "00000000-0000-4000-8000-000000000101",
  periodCode: "2026-10",
  revenue: 100,
  marginBeforeCet: 20,
  marginAfterCet: 15,
  hoursBilled: 10,
  confirmedAt: "2026-11-01T12:00:00Z",
};

const prospect = { id: "establishment", agency_client_id: valid.agencyClientId, commercial_id: "commercial", statut: "prospect" };
const existing = {
  id: "actual",
  user_id: "historical-commercial",
  etablissement_id: prospect.id,
  period_code: valid.periodCode,
  source: "agence",
  statut_cloture: "confirme",
  cloture_at: "2026-10-31T12:00:00Z",
  chiffre_affaires: 50,
  marge: 9,
  marge_apres_cet: 8,
  heures_facturees: 5,
};

async function sync(actuals, { establishments = [prospect], performances = [], history = [], coverage, targeted = false } = {}) {
  const financialWrites = [];
  const journalWrites = [];
  const requests = [];
  let handler;
  const tables = {
    establishments,
    establishment_assignment_history: history,
    agency_bridge_journal: { id: "journal" },
    performances_clients: performances,
  };
  const createClient = () => ({
    from(table) {
      assert.ok(Object.hasOwn(tables, table));
      const query = {
        then(resolve, reject) {
          return Promise.resolve({ data: tables[table], error: null }).then(resolve, reject);
        },
      };
      for (const method of ["select", "eq", "not", "in", "order", "range", "single", "gte", "lte"]) {
        query[method] = () => query;
      }
      query.eq = (column) => {
        assert.ok(table !== "establishments" || column !== "statut", "Un prospect rapproché ne doit pas être filtré");
        return query;
      };
      for (const method of ["insert", "update", "upsert"]) {
        query[method] = (payload) => {
          if (table === "performances_clients") financialWrites.push({ method, payload });
          if (table === "agency_bridge_journal") journalWrites.push(payload);
          return query;
        };
      }
      return query;
    },
  });
  runInNewContext(outputText, {
    Deno: { env: { get: () => "test-secret" }, serve: (callback) => { handler = callback; } },
    createClient,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return Response.json({ actuals, ...(coverage !== undefined ? { erpMonths: coverage } : {}) });
    },
    Request, Response, TextEncoder, crypto,
  });
  const response = await handler(new Request("http://localhost", {
    method: "POST",
    headers: { "x-adaptel-cron-secret": "test-secret" },
    body: JSON.stringify({ fromPeriod: "2026-10", toPeriod: "2026-11", ...(targeted ? { agencyClientIds: [valid.agencyClientId] } : {}) }),
  }));
  return { status: response.status, body: await response.json(), financialWrites, journalWrites, requests };
}

for (const field of ["marginBeforeCet", "marginAfterCet", "hoursBilled"]) {
  test(`la fonction Edge refuse ${field} absent, null ou non numérique`, async () => {
    for (const value of [undefined, null, "", "invalide", "0", false, [], {}]) {
      const result = await sync([{ ...valid, [field]: value }]);
      assert.equal(result.status, 502, `${field} = ${JSON.stringify(value)}`);
      assert.equal(result.body.skippedInvalid, 1);
      assert.equal(result.financialWrites.length, 0);
    }
  });
}

test("la fonction Edge conserve les zéros numériques explicites", async () => {
  const result = await sync([{ ...valid, marginBeforeCet: 0, marginAfterCet: 0, hoursBilled: 0 }]);
  assert.equal(result.status, 200);
  assert.equal(result.body.insertedActuals, 1);
  assert.equal(result.financialWrites.length, 1);
  const { marge, marge_apres_cet, heures_facturees } = result.financialWrites[0].payload[0];
  assert.deepEqual([marge, marge_apres_cet, heures_facturees], [0, 0, 0]);
});

test("la fonction Edge rejette tout le lot si une ligne est invalide", async () => {
  const result = await sync([valid, { ...valid, periodCode: "2026-11", hoursBilled: -1 }]);
  assert.equal(result.status, 502);
  assert.equal(result.body.skippedInvalid, 1);
  assert.equal(result.financialWrites.length, 0);
});

test("un prospect rapproché contribue au commercial du mois sans réécriture de son statut ni prime de rattrapage", async () => {
  const result = await sync([valid], { performances: [{ ...existing, etablissement_id: "other" }], targeted: true });
  assert.equal(result.status, 200);
  assert.equal(result.requests[0].includeErpCoverage, undefined);
  const row = result.financialWrites[0].payload[0];
  assert.equal(row.user_id, "commercial");
  assert.equal(row.statut_cloture, "confirme");
  assert.equal(row.prime_taux, 0);
  assert.equal(row.prime_montant, 0);
});

test("une attribution ultérieure ne transforme pas un mois historiquement sans commercial", async () => {
  const result = await sync([valid], { history: [{
    etablissement_id: prospect.id, previous_commercial_id: null, new_commercial_id: "commercial", changed_at: "2026-11-10T00:00:00Z",
  }] });
  assert.equal(result.status, 200);
  assert.equal(result.body.skippedWithoutCommercial, 0);
  assert.equal(result.body.unassignedActuals, 1);
  assert.equal(result.financialWrites.length, 1);
  const row = result.financialWrites[0].payload[0];
  assert.equal(row.user_id, null);
  assert.equal(row.prime_taux, 0);
  assert.equal(row.prime_montant, 0);
  assert.equal(row.chiffre_affaires, 100);
});

test("une révision ERP garde le commercial historique et ne rouvre pas la prime", async () => {
  const result = await sync([valid], { performances: [existing] });
  assert.equal(result.status, 200);
  assert.equal(result.body.updatedActuals, 1);
  assert.equal(result.financialWrites.length, 1);
  const row = result.financialWrites[0].payload[0];
  assert.equal(row.user_id, existing.user_id);
  assert.equal(row.statut_cloture, "confirme");
  assert.equal(row.prime_montant, undefined);
  assert.deepEqual([row.chiffre_affaires, row.marge, row.marge_apres_cet, row.heures_facturees], [100, 20, 15, 10]);
});

test("le bilan distingue les réels reçus, non reliés, non transmis et non reconnus", async () => {
  const notTransmitted = "00000000-0000-4000-8000-000000000102";
  const withoutLink = "00000000-0000-4000-8000-000000000103";
  const month = { periodCode: valid.periodCode, revenue: 450, marginBeforeCet: 80, marginAfterCet: 78,
    hoursBilled: 42, confirmedAgencyClientIds: [valid.agencyClientId, notTransmitted, withoutLink], unmatchedErpRows: 1 };
  const result = await sync([valid], {
    establishments: [{ ...prospect, commercial_id: null }, { ...prospect, id: "other", agency_client_id: notTransmitted }],
    coverage: [month],
  });
  assert.equal(result.status, 200);
  assert.equal(result.requests.length, 1);
  assert.equal(result.requests[0].includeErpCoverage, true);
  assert.equal(result.body.receivedActuals, 1);
  assert.equal(result.body.skippedWithoutCommercial, 0);
  assert.equal(result.body.unassignedActuals, 1);
  assert.deepEqual(result.body.erpCoverage, { erpRows: 4, withoutLink: 1, unrecognizedErp: 1, notTransmitted: 1 });
  assert.equal(result.financialWrites.length, 1);
  assert.equal(result.financialWrites[0].payload[0].user_id, null);
  assert.equal(result.journalWrites.at(-1).response_body.crmCoverageVerified, true);
  assert.deepEqual(result.journalWrites.at(-1).response_body.erpMonths, [month]);
  const noLinks = await sync([], { establishments: [], coverage: [month] });
  assert.deepEqual(noLinks.requests[0].agencyClientIds, []);
  assert.equal(noLinks.body.erpCoverage.withoutLink, 3);
  assert.equal((await sync([valid])).body.erpCoverage, null);
});

test("un doublon ou une couverture incohérente ne donne lieu à aucun résultat financier", async () => {
  for (const result of [await sync([valid, valid]), await sync([valid], { coverage: [] }), await sync([valid], { coverage: null })]) {
    assert.equal(result.status, 502);
    assert.equal(result.financialWrites.length, 0);
    assert.ok(!result.journalWrites.some((entry) => entry.response_body?.crmCoverageVerified));
  }
});

test("le rapprochement Edge contrôle le portefeuille jusqu’à l’écriture", async () => {
  const establishmentId = "00000000-0000-4000-8000-000000000221";
  const callerId = "00000000-0000-4000-8000-000000000222";
  const otherId = "00000000-0000-4000-8000-000000000223";
  const call = async ({
    owner = callerId, role = "commercial", reassigned = false, duplicate = false, readable = true, raced = false,
  } = {}) => {
    let handler;
    let agencyRequests = 0;
    let applied = 0;
    let writeAttempted = false;
    const createClient = (_url, _key, options) => ({
      auth: { getUser: async () => ({ data: { user: { id: callerId } } }) },
      from(table) {
        const criteria = new Map();
        let update = null;
        let conflict = false;
        const query = {
          select: () => query,
          eq: (field, value) => { criteria.set(field, value); return query; },
          is: (field, value) => { criteria.set(field, value); return query; },
          or: () => { conflict = true; return query; },
          neq: () => query,
          limit: () => query,
          insert: () => query,
          update: (payload) => { update = payload; return query; },
          single: () => query,
          maybeSingle: () => query,
          then(resolve, reject) {
            let data;
            if (table === "profiles") data = { id: callerId, role, actif: true };
            else if (table === "agency_bridge_journal") data = { id: "journal" };
            else if (conflict) data = duplicate || (raced && writeAttempted)
              ? [{ id: otherId, agency_client_id: valid.agencyClientId }] : [];
            else if (criteria.get("id") === otherId && options?.global) {
              data = readable ? { id: otherId, nom: "Fiche déjà rapprochée" } : null;
            }
            else if (!update) data = { id: establishmentId, statut: "client", commercial_id: owner };
            else {
              writeAttempted = true;
              if (raced) return Promise.resolve({ data: null, error: { code: "23505" } }).then(resolve, reject);
              assert.equal(criteria.get("statut"), "client");
              assert.equal(criteria.get("agency_client_id"), null);
              assert.equal(criteria.get("erp_client_code"), null);
              if (role === "commercial") assert.equal(criteria.get("commercial_id"), callerId);
              const storedOwner = reassigned ? otherId : owner;
              if (criteria.has("commercial_id") && criteria.get("commercial_id") !== storedOwner) data = null;
              else { applied++; data = { id: establishmentId, ...update }; }
            }
            return Promise.resolve({ data, error: null }).then(resolve, reject);
          },
        };
        return query;
      },
    });
    runInNewContext(outputText, {
      Deno: { env: { get: () => "test-secret" }, serve: (callback) => { handler = callback; } },
      createClient, Request, Response, TextEncoder, crypto,
      fetch: async () => {
        agencyRequests++;
        return Response.json({ clients: [{ agencyClientId: valid.agencyClientId, erpClientCode: "RECETTE" }] });
      },
    });
    const response = await handler(new Request("http://localhost", {
      method: "POST", headers: { Authorization: "Bearer mock" },
      body: JSON.stringify({ operation: "link_agency_client", establishmentId, agencyClientId: valid.agencyClientId, erpClientCode: "RECETTE" }),
    }));
    return { status: response.status, applied, agencyRequests, data: await response.json() };
  };
  const metrics = ({ status, applied, agencyRequests }) => [status, applied, agencyRequests];
  assert.deepEqual(metrics(await call({ owner: otherId })), [403, 0, 0]);
  assert.deepEqual(metrics(await call({ reassigned: true })), [409, 0, 1]);
  assert.deepEqual(metrics(await call()), [200, 1, 1]);
  assert.deepEqual(metrics(await call({ role: "admin", owner: otherId })), [200, 1, 1]);

  for (const options of [{ duplicate: true }, { raced: true }]) {
    const result = await call(options);
    assert.deepEqual(metrics(result), [409, 0, 1]);
    assert.match(result.data.error, /déjà lié à une autre fiche CRM/);
    assert.deepEqual(result.data.conflictingEstablishment, { id: otherId, nom: "Fiche déjà rapprochée" });
  }
  const hidden = await call({ duplicate: true, readable: false });
  assert.equal(hidden.status, 409);
  assert.equal(hidden.data.conflictingEstablishment, undefined);
});

test("un réel ERP du portefeuille Agence est enregistré sans commercial", async () => {
  const establishment = { ...prospect, commercial_id: null, is_agency: true };
  const result = await sync([valid], { establishments: [establishment] });
  assert.equal(result.status, 200);
  assert.equal(result.body.skippedWithoutCommercial, 0);
  const row = result.financialWrites[0].payload[0];
  assert.equal(row.user_id, null);
  assert.deepEqual([row.chiffre_affaires, row.marge, row.marge_apres_cet, row.heures_facturees], [100, 20, 15, 10]);
});

test("un passage en Agence préserve le commercial des mois antérieurs", async () => {
  const establishment = { ...prospect, commercial_id: null, is_agency: true };
  const result = await sync([valid, { ...valid, periodCode: "2026-11" }], {
    establishments: [establishment],
    history: [{ etablissement_id: prospect.id, previous_commercial_id: "commercial", new_commercial_id: null,
      previous_is_agency: false, new_is_agency: true, changed_at: "2026-11-10T00:00:00Z" }],
  });
  assert.equal(result.body.insertedActuals, 2);
  assert.deepEqual(Array.from(result.financialWrites[0].payload, (row) => row.user_id), ["commercial", null]);
});
