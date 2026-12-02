import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/portfolio.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { portfolioCommercialId, matchesPortfolioSearch, readPortfolioPages } =
  await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("la vue globale ne fournit aucun identifiant commercial", () => {
  assert.equal(portfolioCommercialId("tous"), null);
  assert.equal(portfolioCommercialId(null), null);
  assert.equal(portfolioCommercialId("4c13a25e-6108-4987-a17a-3aae9494be33"), "4c13a25e-6108-4987-a17a-3aae9494be33");
});

test("la recherche retrouve Part Dieu avec un trait d’union ou des espaces", () => {
  const fields = ["Courtepaille Part Dieu", "Lyon", null];
  assert.equal(matchesPortfolioSearch(" Courtepaille Part-Dieu ", fields), true);
  assert.equal(matchesPortfolioSearch("PART–DIEU", fields), true);
  assert.equal(matchesPortfolioSearch("part   dieu", fields), true);
  assert.equal(matchesPortfolioSearch("lyon", fields), true);
  assert.equal(matchesPortfolioSearch("part ouest", fields), false);
  assert.equal(matchesPortfolioSearch("ecole", ["École"]), true);
});

test("les pages au-delà de 1 000 lignes alimentent la recherche et le total", async () => {
  const all = Array.from({ length: 1141 }, (_, id) => ({ id, nom: `Fiche ${id}` }));
  all[1080].nom = "Courtepaille Part Dieu";
  const requested = [];
  const rows = await readPortfolioPages(async (from, to) => {
    requested.push([from, to]);
    return { data: all.slice(from, to + 1), error: null };
  });
  assert.deepEqual(requested, [[0, 499], [500, 999], [1000, 1499]]);
  assert.equal(rows.length, 1141);
  assert.deepEqual(rows.filter(({ nom }) => matchesPortfolioSearch("Part-Dieu", [nom])).map(({ id }) => id), [1080]);
});

test("une erreur de pagination n’est pas présentée comme un total partiel", async () => {
  await assert.rejects(readPortfolioPages(async (from) => from === 0
    ? { data: Array(500).fill({ id: 1 }), error: null }
    : { data: null, error: { message: "Requête échouée" } }
  ), /Requête échouée/);
});
