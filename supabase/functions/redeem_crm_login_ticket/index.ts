import { createClient } from "https://esm.sh/@supabase/supabase-js@2.81.1";
import { crmAuthUrl, crmTicketAccessEnabled, DEFAULT_CRM_ORIGIN, privateJson, ticketHash } from "../_shared/crm-app-auth.ts";

const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

export async function redeemCrmLoginTicket(request: Request, configuration = {
  origin: Deno.env.get("CRM_APP_ORIGIN") ?? DEFAULT_CRM_ORIGIN,
  enabled: Deno.env.get("CRM_APP_ACCESS_ENABLED"),
}) {
  try {
    const origin = crmAuthUrl(configuration.origin).origin;
    if (request.headers.get("Origin") !== origin) return privateJson({ error: "Origine refusée." }, 403);
    const cors = {
      "Access-Control-Allow-Origin": origin, "Vary": "Origin",
      "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
    };
    const respond = (body: object, status = 200) => privateJson(body, status, cors);
    const invalid = () => respond({ error: "Ce lien est invalide, expiré ou déjà utilisé. Rouvrez le CRM depuis l’App Agence." }, 403);
    if (request.method === "OPTIONS") return respond({});
    if (request.method !== "POST") return respond({ error: "Méthode non autorisée." }, 405);
    if (!crmTicketAccessEnabled(configuration.enabled)) {
      return respond({ error: "La connexion depuis l’App Agence est temporairement indisponible." }, 503);
    }

    try {
      const body = await request.json().catch(() => null);
      if (typeof body?.ticket !== "string" || !/^[0-9a-f]{64}$/.test(body.ticket)) return invalid();
      const url = Deno.env.get("SUPABASE_URL");
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
      if (!url || !serviceKey || !anonKey) throw new Error("Configuration Auth incomplète");
      const admin = createClient(url, serviceKey, noSession);
      const publicAuth = createClient(url, anonKey, noSession);
      const hash = await ticketHash(body.ticket);
      const { data: ticket, error: ticketError } = await admin.from("crm_app_login_tickets")
        .select("app_user_id,crm_user_id").eq("ticket_hash", hash).is("used_at", null)
        .gt("expires_at", new Date().toISOString()).maybeSingle();
      if (ticketError) throw ticketError;
      if (!ticket) return invalid();

      const { data: crmUserId, error: consumeError } = await admin.rpc("crm_app_consume_ticket", {
        p_hash: hash, p_expected_crm_id: ticket.crm_user_id,
      });
      if (consumeError) throw consumeError;
      if (!crmUserId) return invalid();

      const { data: account, error: accountError } = await admin.auth.admin.getUserById(crmUserId);
      const email = account.user?.email;
      if (accountError || !email) return invalid();

      // Le type recovery cible un utilisateur existant. Ne jamais suivre
      // action_link ni transmettre email_otp, hashed_token ou une URL Auth.
      const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "recovery", email });
      if (linkError || link.user?.id !== crmUserId || !link.properties?.hashed_token) {
        throw new Error("Vérification d’identité CRM impossible");
      }
      const { data: verified, error: verifyError } = await publicAuth.auth.verifyOtp({
        type: "recovery", token_hash: link.properties.hashed_token,
      });
      if (verifyError || !verified.session) throw new Error("Session Auth CRM indisponible");

      const session = verified.session;
      try {
        const [profile, currentLink] = await Promise.all([
          admin.from("profiles").select("actif").eq("id", crmUserId).maybeSingle(),
          admin.from("crm_app_user_links").select("crm_user_id").eq("app_user_id", ticket.app_user_id).maybeSingle(),
        ]);
        if (profile.error || currentLink.error || verified.user?.id !== crmUserId ||
            !profile.data?.actif || currentLink.data?.crm_user_id !== crmUserId) {
          await admin.auth.admin.signOut(session.access_token, "local");
          return invalid();
        }
      } catch {
        await admin.auth.admin.signOut(session.access_token, "local");
        throw new Error("Contrôle du profil CRM indisponible");
      }
      return respond({ access_token: session.access_token, refresh_token: session.refresh_token });
    } catch {
      return respond({ error: "Connexion CRM indisponible. Rouvrez le CRM depuis l’App Agence." }, 503);
    }
  } catch {
    return privateJson({ error: "Connexion CRM indisponible." }, 503);
  }
}

Deno.serve((request) => redeemCrmLoginTicket(request));
