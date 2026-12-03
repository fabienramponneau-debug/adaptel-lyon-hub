import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/reporting-finance.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
const { estimateCommission, planningLabel } = await import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"));
const eligible = { clientName: "Recette", planningRevenue: 1200, marginRate: 0.25, commissionRate: 0.07, lastConfirmedPeriod: "2026-10" };

test("l’estimation combine le planning, la marge réelle et le barème transmis", () => {
  for (const [commissionRate, expected] of [[0.07, 21], [0.04, 12], [0.03, 9]]) {
    assert.ok(Math.abs(estimateCommission({ ...eligible, commissionRate }) - expected) < 1e-8);
  }
  assert.equal(estimateCommission({ ...eligible, planningRevenue: 0 }), 0);
  assert.equal(estimateCommission({ ...eligible, marginRate: -0.15 }), 0);
});

test("une base ou un taux manquant rend la prime non estimable", () => {
  for (const key of ["planningRevenue", "marginRate", "commissionRate", "lastConfirmedPeriod"]) {
    assert.equal(estimateCommission({ ...eligible, [key]: null }), null);
  }
  assert.equal(estimateCommission({ ...eligible, commissionRate: 0 }), null);
});

test("l’absence de planning et un zéro synchronisé ont des affichages distincts", () => {
  const euros = (amount) => `${amount} €`;
  assert.equal(planningLabel(null, euros), "Pas de planning");
  assert.equal(planningLabel(0, euros), "0 €");
});
