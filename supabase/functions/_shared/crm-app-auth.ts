export const DEFAULT_CRM_ORIGIN = "https://adaptel-lyon-hub.vercel.app";
const CRM_TICKET_ACCESS_ENABLED = true;
export const CRM_APP_OPERATIONS = new Set([
  "list_crm_user_links", "set_crm_access", "create_crm_login_ticket",
]);

export const privateJson = (body: object, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers, "Content-Type": "application/json",
      "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    },
  });

export function randomToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function ticketHash(ticket: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ticket))));
}

export function crmTicketAccessEnabled(override: string | undefined) {
  return override === undefined ? CRM_TICKET_ACCESS_ENABLED : override === "true";
}

export function crmAuthUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Origine CRM invalide");
  return new URL("/auth", url.origin);
}
