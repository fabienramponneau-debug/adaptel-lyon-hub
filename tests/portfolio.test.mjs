import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/portfolio.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { portfolioCommercialId, readPortfolioPages } =
  await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("la vue globale ne fournit aucun identifiant commercial", () => {
  assert.equal(portfolioCommercialId("tous"), null);
  assert.equal(portfolioCommercialId(null), null);
  assert.equal(portfolioCommercialId("4c13a25e-6108-4987-a17a-3aae9494be33"), "4c13a25e-6108-4987-a17a-3aae9494be33");
});

test("la recherche du portefeuille interroge le moteur SQL avec les filtres", () => {
  const page = readFileSync(new URL("../src/pages/Etablissements.tsx", import.meta.url), "utf8");
  assert.match(page, /supabase.rpc\("search_crm_establishments",/);
  assert.match(page, /p_query: search, p_active:/);
  assert.match(page, /p_group: searchGroup, p_sector: searchSector, p_activity: searchActivity, p_city: searchCity/);
});

test("les pages au-delà de 1 000 lignes alimentent le portefeuille non recherché", async () => {
  const all = Array.from({ length: 1141 }, (_, id) => ({ id, nom: `Fiche ${id}` }));
  all[1080].nom = "Courtepaille Part Dieu";
  const requested = [];
  const rows = await readPortfolioPages(async (from, to) => {
    requested.push([from, to]);
    return { data: all.slice(from, to + 1), error: null };
  });
  assert.deepEqual(requested, [[0, 499], [500, 999], [1000, 1499]]);
  assert.equal(rows.length, 1141);
  assert.equal(rows[1080].nom, "Courtepaille Part Dieu");
});

test("une erreur de pagination n’est pas présentée comme un total partiel", async () => {
  await assert.rejects(readPortfolioPages(async (from) => from === 0
    ? { data: Array(500).fill({ id: 1 }), error: null }
    : { data: null, error: { message: "Requête échouée" } }
  ), /Requête échouée/);
});
