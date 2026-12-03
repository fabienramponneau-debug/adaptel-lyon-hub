export interface CommissionEstimateInput {
  clientName: string;
  planningRevenue: number | null;
  marginRate: number | null;
  lastConfirmedPeriod: string | null;
  commissionRate: number | null;
}

export function estimateCommission(input: CommissionEstimateInput): number | null {
  const { planningRevenue, marginRate, commissionRate } = input;
  if (planningRevenue === null || marginRate === null || commissionRate === null
    || !input.lastConfirmedPeriod || !Number.isFinite(planningRevenue) || !Number.isFinite(marginRate)
    || !Number.isFinite(commissionRate) || planningRevenue < 0 || commissionRate <= 0) return null;
  return planningRevenue * Math.max(0, marginRate) * commissionRate;
}

export function planningLabel(value: number | null, format: (amount: number) => string) {
  return value === null ? "Pas de planning" : format(value);
}
