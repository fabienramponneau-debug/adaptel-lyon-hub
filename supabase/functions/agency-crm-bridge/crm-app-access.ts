import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.81.1";
import {
  crmAuthUrl, crmTicketAccessEnabled, privateJson, randomToken, ticketHash,
} from "../_shared/crm-app-auth.ts";

type RequestBody = {
  operation: string;
  actor?: { isAdmin?: boolean };
  appUserId?: string;
  crmUserId?: string;
  mode?: "existing" | "create" | "disable";
  role?: "admin" | "commercial";
  prenom?: string;
  nom?: string;
};

const uuid = (value: string | undefined): value is string =>
  typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const denied = () => privateJson({ error: "Accès CRM non autorisé." }, 403);

export async function crmAppAccess(
  admin: SupabaseClient, body: RequestBody, appActorId: string,
  configuration: { enabled: string | undefined; crmOrigin: string },
) {
  const findLink = async (appUserId: string) => {
    const { data, error } = await admin.from("crm_app_user_links")
      .select("crm_user_id").eq("app_user_id", appUserId).maybeSingle();
    if (error) throw error;
    return data?.crm_user_id as string | undefined;
  };

  // isAdmin est une attestation du serveur App déjà authentifié par le pont.
  if (body.operation !== "create_crm_login_ticket" && body.actor?.isAdmin !== true) return denied();

  if (body.operation === "list_crm_user_links") {
    const { data, error } = await admin.from("crm_app_user_links")
      .select("app_user_id,crm_user_id,changed_by_app_user_id,changed_at,profiles(role,actif)")
      .order("app_user_id");
    if (error) throw error;
    return privateJson({ links: data });
  }

  if (!uuid(body.appUserId)) return privateJson({ error: "Identifiant App invalide." }, 400);
  const appUserId = body.appUserId.toLowerCase();
  const prior = await findLink(appUserId);

  if (body.operation === "create_crm_login_ticket") {
    if (!crmTicketAccessEnabled(configuration.enabled)) {
      return privateJson({ error: "La connexion depuis l’App Agence est temporairement indisponible." }, 503);
    }
    if (appUserId !== appActorId.toLowerCase() || !prior) return denied();
    const url = crmAuthUrl(configuration.crmOrigin);
    const token = randomToken();
    const { data, error } = await admin.rpc("crm_app_issue_ticket", {
      p_app_user_id: appUserId, p_expected_crm_id: prior, p_hash: await ticketHash(token),
    });
    if (error) throw error;
    if (!data) return denied();
    url.hash = new URLSearchParams({ crm_ticket: token }).toString();
    return privateJson({ url: url.toString() });
  }

  if (body.mode === "disable") {
    const { error } = await admin.rpc("crm_app_set_access", {
      p_app_user_id: appUserId, p_crm_user_id: null, p_previous_crm_id: prior ?? null,
      p_role: null, p_actor: appActorId,
    });
    if (error?.code === "23505") return privateJson({ error: "La liaison a changé. Rechargez la liste." }, 409);
    if (error) throw error;
    return privateJson({ enabled: false });
  }

  if (body.role !== "admin" && body.role !== "commercial") {
    return privateJson({ error: "Rôle CRM invalide." }, 400);
  }
  let crmUserId = typeof body.crmUserId === "string" ? body.crmUserId.toLowerCase() : undefined;
  let createdUserId: string | undefined;
  if (body.mode === "existing") {
    if (!uuid(crmUserId)) return privateJson({ error: "Identifiant CRM invalide." }, 400);
  } else if (body.mode === "create") {
    if (prior) return privateJson({ error: "Un compte CRM est déjà lié." }, 409);
    const prenom = typeof body.prenom === "string" ? body.prenom.trim().slice(0, 100) : "";
    const nom = typeof body.nom === "string" ? body.nom.trim().slice(0, 100) : "";
    if (!prenom || !nom) return privateJson({ error: "Prénom et nom requis." }, 400);
    const { data, error } = await admin.auth.admin.createUser({
      email: `crm+${appUserId}@crm-app-only.invalid`, email_confirm: true,
      password: randomToken(), user_metadata: { prenom, nom },
    });
    if (error?.code === "email_exists") return privateJson({ error: "Compte déjà créé. Sélectionnez son identifiant CRM." }, 409);
    if (error || !data.user) throw new Error("Création CRM impossible");
    crmUserId = createdUserId = data.user.id;
  } else {
    return privateJson({ error: "Action CRM invalide." }, 400);
  }

  const { error } = await admin.rpc("crm_app_set_access", {
    p_app_user_id: appUserId, p_crm_user_id: crmUserId, p_previous_crm_id: prior ?? null,
    p_role: body.role, p_actor: appActorId,
  });
  if (error?.code === "23505") {
    // Une erreur SQL de conflit confirme le rollback de cette mutation.
    // Sur erreur de transport, conserver le compte pour réconciliation manuelle.
    if (createdUserId) await admin.auth.admin.deleteUser(createdUserId);
    return privateJson({ error: "Ce compte CRM ou ce compte App est déjà lié." }, 409);
  }
  if (error) throw error;
  return privateJson({ enabled: true, crmUserId });
}
