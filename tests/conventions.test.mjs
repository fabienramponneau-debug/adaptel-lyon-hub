import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../supabase/functions/sync-agency-actuals/index.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source.replace(/^import .*;$/m, ""), { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const convention = (n, extra) => ({ dossierId: id(900 + n), crmEstablishmentId: null, agencyClientId: null, status: "envoyee", ...extra });

/** `visibles` : fiches rendues par la RLS de l'utilisateur connecté. */
async function lister(body, { visibles = [], actif = true } = {}) {
  let handler;
  const createClient = (_url, key) => ({
    auth: { getUser: async () => ({ data: { user: { id: "user" } }, error: null }) },
    from(table) {
      const filtres = [];
      const query = { then: (ok, ko) => Promise.resolve({ data: resultat(), error: null }).then(ok, ko) };
      const resultat = () => {
        if (table === "profiles") return { id: "user", role: "commercial", actif };
        if (table === "agency_bridge_journal") return { id: "journal" };
        assert.equal(key, "anon", "Les fiches doivent être lues avec les droits de l'utilisateur");
        return visibles.filter((x) => filtres.every((f) => f(x)));
      };
      for (const m of ["select", "insert", "update", "single", "maybeSingle"]) query[m] = () => query;
      query.eq = (c, v) => { filtres.push((x) => x[c] === v); return query; };
      query.in = (c, v) => { filtres.push((x) => v.includes(x[c])); return query; };
      return query;
    },
  });
  runInNewContext(outputText, {
    Deno: { env: { get: (k) => (k === "SUPABASE_ANON_KEY" ? "anon" : "secret") }, serve: (f) => { handler = f; } },
    createClient, Request, Response, TextEncoder, crypto,
    fetch: async () => Response.json({ conventions: [
      convention(1, { crmEstablishmentId: id(1) }), convention(2, { agencyClientId: id(20) }), convention(3, { crmEstablishmentId: id(3) }), convention(4),
    ] }),
  });
  const r = await handler(new Request("http://localhost", { method: "POST", headers: { Authorization: "Bearer jeton" }, body: JSON.stringify({ operation: "list_conventions", ...body }) }));
  return { status: r.status, body: await r.json() };
}
const visibles = [{ id: id(1), nom: "Prospect", commercial_id: "user", agency_client_id: null }, { id: id(2), nom: "Client", commercial_id: "user", agency_client_id: id(20) }];

test("un commercial ne reçoit que les conventions de ses fiches visibles", async () => {
  const { status, body } = await lister({}, { visibles });
  assert.equal(status, 200);
  assert.deepEqual(body.conventions.map((x) => x.establishmentName), ["Prospect", "Client"]);
});

test("une fiche précise ne renvoie que ses conventions", async () => {
  const { body } = await lister({ establishmentId: id(2) }, { visibles });
  assert.deepEqual(body.conventions.map((x) => x.establishmentId), [id(2)]);
  assert.equal((await lister({ establishmentId: "x" }, { visibles })).status, 400);
});

test("un compte inactif est refusé", async () => {
  assert.equal((await lister({}, { visibles, actif: false })).status, 403);
});
