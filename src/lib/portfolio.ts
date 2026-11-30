export function portfolioCommercialId(selection: string | null) {
  return selection === "tous" ? null : selection;
}

function normalizeSearch(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[\p{P}\s]+/gu, " ").trim();
}

export function matchesPortfolioSearch(query: string, fields: (string | null | undefined)[]) {
  const needle = normalizeSearch(query);
  return !needle || fields.some((field) => field && normalizeSearch(field).includes(needle));
}

export async function readPortfolioPages<T>(
  queryPage: (from: number, to: number) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>,
) {
  const pageSize = 500;
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await queryPage(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!data) throw new Error("Réponse portefeuille vide.");
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}
