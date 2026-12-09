import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL("../supabase/migrations/20261209133000_crm_commission_details_v1.sql", import.meta.url), "utf8");

test("le détail des primes est une lecture avec le même contrôle que les totaux", () => {
  assert.match(migration, /create or replace function public\.crm_commission_details_v1/);
  assert.match(migration, /security definer/i);
  assert.match(migration, /set search_path = pg_catalog, public/);
  assert.match(migration, /Compte CRM inactif/);
  assert.match(migration, /prime_beneficiaire_id = effective_user_id/);
  assert.match(migration, /statut_cloture = 'confirme'/);
  assert.match(migration, /prime_montant is not null/);
  assert.match(migration, /revoke all on function public\.crm_commission_details_v1\(integer, uuid\) from public, anon/);
  assert.match(migration, /grant execute on function public\.crm_commission_details_v1\(integer, uuid\) to authenticated/);
  assert.equal(migration.includes("crm_commission_totals_v1"), false);
  assert.equal(/alter table|drop table|drop column|insert into|update public|delete from/i.test(migration), false);
});
