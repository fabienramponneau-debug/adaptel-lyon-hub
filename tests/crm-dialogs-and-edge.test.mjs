import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const { outputText } = ts.transpileModule(read("src/lib/edge-failure.ts"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { readEdgeFailure } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("un refus Edge conserve le message métier et la fiche accessible du conflit 409", async () => {
  const conflict = { id: "00000000-0000-4000-8000-000000000221", nom: "Client déjà lié" };
  const error = { message: "Edge Function returned a non-2xx status code",
    context: Response.json({ error: "Ce client agence est déjà lié à une autre fiche CRM.", conflictingEstablishment: conflict }, { status: 409 }) };
  assert.deepEqual(await readEdgeFailure(error, "Rapprochement impossible."), {
    message: "Ce client agence est déjà lié à une autre fiche CRM.", conflict,
  });
  assert.equal(error.context.bodyUsed, false);
  assert.equal((await readEdgeFailure({ context: Response.json({ conflictingEstablishment: conflict }, { status: 403 }) }, "Refus")).conflict, null);
});

test("l’erreur générique du SDK ne s’affiche pas en cas de réseau ou de réponse non JSON", async () => {
  const fallback = "Recherche agence impossible.";
  const generic = "Edge Function returned a non-2xx status code";
  assert.equal((await readEdgeFailure({ message: generic }, fallback)).message, fallback);
  assert.equal((await readEdgeFailure({ context: new Response("<html>", { status: 502 }) }, fallback)).message, fallback);
  assert.equal((await readEdgeFailure(null, fallback, { error: generic })).message, fallback);
  assert.equal((await readEdgeFailure(null, fallback, { error: "Session expirée." })).message, "Session expirée.");
});

test("les écrans CRM n’appellent plus les dialogues natifs", () => {
  const root = new URL("../src/", import.meta.url);
  for (const name of readdirSync(root, { recursive: true })) {
    if (!/\.tsx?$/.test(name)) continue;
    const source = readFileSync(new URL(name.replaceAll("\\", "/"), root), "utf8");
    assert.doesNotMatch(source, /\b(?:(?:window|globalThis)\s*\.\s*)?(?:alert|confirm|prompt)\s*\(/, name);
  }
  assert.match(read("src/hooks/useCrmDialog.tsx"), /<AlertDialogContent/);
});

test("le portefeuille se rafraîchit au retour et à la prise de focus de la recherche, sans minuterie", () => {
  const page = read("src/pages/Etablissements.tsx");
  assert.match(page, /addEventListener\("visibilitychange", refreshVisiblePortfolio\)/);
  assert.match(page, /addEventListener\("focus", refreshVisiblePortfolio\)/);
  assert.match(page, /onFocus=\{refreshVisiblePortfolio\}/);
  assert.match(page, /Date.now\(\) - lastFetchStartedAt.current < 400/);
  assert.doesNotMatch(page, /setInterval\(/);
});
