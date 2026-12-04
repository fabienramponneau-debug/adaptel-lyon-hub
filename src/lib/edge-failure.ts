export interface ConflictingEstablishment {
  id: string;
  nom: string;
}

export async function readEdgeFailure(error: unknown, fallback: string, data?: { error?: unknown }) {
  const context = error && typeof error === "object" && "context" in error ? error.context : null;
  const response = context instanceof Response ? context : null;
  let payload = null;
  try {
    payload = response ? await response.clone().json() : null;
  } catch {
    // Une réponse vide ou non JSON conserve le message de repli.
  }
  const message = [payload?.error, payload?.message, data?.error].find((value): value is string =>
    typeof value === "string" && value.trim() !== "" && !/^Edge Function returned /i.test(value.trim())
  )?.trim() ?? fallback;
  const candidate = payload?.conflictingEstablishment;
  const conflict: ConflictingEstablishment | null = response?.status === 409
    && typeof candidate?.id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(candidate.id)
    && typeof candidate?.nom === "string" ? { id: candidate.id, nom: candidate.nom } : null;
  return { message, conflict };
}
