import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL("../supabase/migrations/20261211100000_commission_rules_effective_2027.sql", import.meta.url), "utf8");

test("le barème prend effet en 2027-01 et les mois précédents restent à zéro", () => {
  assert.match(migration, /set effective_from = '2027-01'/);
  assert.match(migration, /where rule\.effective_from < '2027-01'/);
  assert.match(migration, /effective_from <= new\.period_code/);
  assert.match(migration, /new\.prime_beneficiaire_id := null/);
  assert.match(migration, /new\.prime_taux := 0/);
  assert.match(migration, /new\.prime_montant := 0/);
  assert.match(migration, /disable trigger freeze_performance_commission_v1/);
  assert.match(migration, /where period_code < '2027-01'/);
  assert.match(migration, /enable trigger freeze_performance_commission_v1/);
  assert.match(migration, /Une prime subsiste avant 2027-01/);
});
