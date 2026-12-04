export function portfolioCommercialId(selection: string | null) {
  return selection === "tous" ? null : selection;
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
