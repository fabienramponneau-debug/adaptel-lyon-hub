import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { crmAppAccess } from "../supabase/functions/agency-crm-bridge/crm-app-access.ts";
import { crmAuthUrl, crmTicketAccessEnabled, DEFAULT_CRM_ORIGIN, privateJson, randomToken, ticketHash } from "../supabase/functions/_shared/crm-app-auth.ts";

const appUserId = "e6727010-6eba-453a-a137-f86832fbcae0";
const otherCrmUserId = "7da6ab57-69f2-4625-b2e1-9c3f1e7c68b4";
const crmUserId = "9a51f918-ecfa-4cf3-9eb3-ef3fb0744bfb";
const config = { enabled: undefined, crmOrigin: "https://crm.example.test" };
const issue = { operation: "create_crm_login_ticket", appUserId };

function fakeAdmin({ profileId = crmUserId, linked = true, active = true } = {}) {
  const calls = [];
  const client = {
    from: () => ({ select: () => ({ eq: () => ({
      maybeSingle: async () => ({ data: linked ? { crm_user_id: profileId } : null }),
    }) }) }),
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { data: active ? "issued" : null };
    },
  };
  return { client, calls };
}

test("l’émission autorisée répond uniquement avec l’URL fragment et ne stocke que le hachage", async () => {
  const { client, calls } = fakeAdmin();
  const response = await crmAppAccess(client, issue, appUserId, config);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ["url"]);
  const url = new URL(body.url);
  assert.equal(url.search, "");
  const token = new URLSearchParams(url.hash.slice(1)).get("crm_ticket");
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.notEqual(token, randomToken());
  assert.deepEqual(calls, [{ name: "crm_app_issue_ticket", args: {
    p_app_user_id: appUserId, p_expected_crm_id: crmUserId, p_hash: await ticketHash(token),
  } }]);
});

test("refuse les comptes non liés, inactifs et les demandes pour le compte d’autrui", async () => {
  for (const fixture of [{ linked: false }, { active: false }]) {
    const { client } = fakeAdmin(fixture);
    assert.equal((await crmAppAccess(client, issue, appUserId, config)).status, 403);
  }
  const { client, calls } = fakeAdmin();
  assert.equal((await crmAppAccess(client, issue, crmUserId, config)).status, 403);
  assert.deepEqual(calls, []);
  const secondProfile = fakeAdmin({ profileId: otherCrmUserId });
  assert.equal((await crmAppAccess(secondProfile.client, issue, appUserId, config)).status, 200);
  assert.equal((await crmAppAccess(secondProfile.client, issue, appUserId, { ...config, enabled: "false" })).status, 503);
});

test("réserve la gestion à l’admin App", async () => {
  const { client, calls } = fakeAdmin({ linked: false });
  const set = { operation: "set_crm_access", appUserId, mode: "create", role: "commercial" };
  assert.equal((await crmAppAccess(client, set, appUserId, config)).status, 403);
  assert.equal((await crmAppAccess(client, { operation: "list_crm_user_links" }, appUserId, config)).status, 403);
  assert.deepEqual(calls, []);
});

test("le secret est vérifié et les opérations sensibles contournent le cache des corps du pont", () => {
  const bridge = readFileSync(new URL("../supabase/functions/agency-crm-bridge/index.ts", import.meta.url), "utf8");
  assert.ok(bridge.indexOf("!providedSecret") < bridge.indexOf("CRM_APP_OPERATIONS.has(operation)"));
  assert.ok(bridge.indexOf("CRM_APP_OPERATIONS.has(operation)") < bridge.indexOf(".insert({"));
});

test("la page CRM efface le fragment avant l’appel et conserve la connexion par mot de passe", () => {
  const page = readFileSync(new URL("../src/pages/Auth.tsx", import.meta.url), "utf8");
  assert.ok(page.indexOf("history.replaceState") < page.indexOf('>("redeem_crm_login_ticket"'));
  assert.match(page, /supabase\.auth\.setSession\(data\)/);
  assert.match(page, /supabase\.auth\.signInWithPassword/);
  assert.match(page, /role="alert"/);
  assert.match(page, /href="#crm-password-login"/);
});

test("le rachat simule une session correspondant au bon compte et rejette la réutilisation, l’expiration et l’inactivité", async () => {
  const file = new URL("../supabase/functions/redeem_crm_login_ticket/index.ts", import.meta.url);
  const source = readFileSync(file, "utf8").replace(/^import .*;$/gm, "")
    .replace("export async function", "async function");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  let handler;
  let used = false;
  let expired = false;
  let active = true;
  let verifications = 0;
  let authUserReads = 0;
  let target = otherCrmUserId;
  const env = {
    CRM_APP_ACCESS_ENABLED: "true",
    CRM_APP_ORIGIN: "https://crm.example.test",
    SUPABASE_URL: "https://supabase.example.test",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    SUPABASE_ANON_KEY: "fixture-anon",
  };
  const admin = {
    from(table) {
      const rows = {
        crm_app_login_tickets: used || expired ? null : { app_user_id: appUserId, crm_user_id: target },
        crm_app_user_links: { crm_user_id: target },
        profiles: { actif: active, role: "commercial" },
      };
      const query = { maybeSingle: async () => ({ data: rows[table] }) };
      for (const method of ["select", "eq", "is", "gt"]) query[method] = () => query;
      return query;
    },
    rpc: async () => {
      if (used || expired || !active) return { data: null };
      used = true;
      return { data: target };
    },
    auth: { admin: {
      getUserById: async () => {
        authUserReads++;
        return { data: { user: { email: "fixture@example.test" } } };
      },
      generateLink: async () => ({ data: { user: { id: target }, properties: {
        action_link: "lien-auth-interne", hashed_token: "hash-auth-interne",
      } } }),
    } },
  };
  const auth = { auth: { verifyOtp: async ({ type, token_hash }) => {
    assert.equal(type, "recovery");
    assert.equal(token_hash, "hash-auth-interne");
    verifications++;
    return { data: { user: { id: target }, session: {
      access_token: "session-factice", refresh_token: "reprise-factice",
    } } };
  } } };
  runInNewContext(outputText, {
    Deno: { env: { get: (name) => env[name] }, serve: (fn) => { handler = fn; } },
    createClient: (_url, key) => key === env.SUPABASE_SERVICE_ROLE_KEY ? admin : auth,
    crmAuthUrl, crmTicketAccessEnabled, DEFAULT_CRM_ORIGIN, privateJson, ticketHash,
  });
  const redeem = () => handler(new Request("https://supabase.example.test", {
    method: "POST", headers: { Origin: env.CRM_APP_ORIGIN }, body: JSON.stringify({ ticket: randomToken() }),
  }));
  const valid = await redeem();
  assert.equal(valid.status, 200);
  assert.deepEqual(await valid.json(), { access_token: "session-factice", refresh_token: "reprise-factice" });
  assert.equal((await redeem()).status, 403);
  used = false;
  expired = true;
  assert.equal((await redeem()).status, 403);
  expired = false;
  active = false;
  assert.equal((await redeem()).status, 403);
  assert.equal(verifications, 1);
  active = true;
  env.CRM_APP_ACCESS_ENABLED = "false";
  const readsBeforeDisabled = authUserReads;
  assert.equal((await redeem()).status, 503);
  target = crmUserId;
  assert.equal((await redeem()).status, 503);
  assert.equal(authUserReads, readsBeforeDisabled);
  delete env.CRM_APP_ACCESS_ENABLED;
  assert.equal((await redeem()).status, 200);
  assert.equal(authUserReads, readsBeforeDisabled + 1);
  assert.equal(used, true);
});
