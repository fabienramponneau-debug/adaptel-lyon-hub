import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useUserView } from "@/contexts/UserViewContext";
import { portfolioCommercialId, readPortfolioPages } from "@/lib/portfolio";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { estimateCommission, planningLabel, type CommissionEstimateInput } from "@/lib/reporting-finance";

export type FinancialTab = "summary" | "forecast" | "actual" | "activity" | "commissions";

interface MonthSummary { objectiveRows: number; forecastRows: number; planningRows: number; hoursRows: number; comparisonRows: number; commissionRows: number; previousRows: number; month: number; objectiveCa: number; objectiveMargin: number; forecastCa: number; forecastMargin: number; planningEstimateCa: number; planningEstimateMargin: number; actualCa: number; actualMargin: number; marginBeforeCet: number; marginAfterCet: number; afterCetRows: number; hoursBilled: number; previousYearCa: number; prime: number; clients: Set<string>; marginReferences: Set<string>; confirmed: boolean; actualRows: number; confirmedRows: number }
interface AgencyMonth { periodCode: string; actualRows: number; planningRows: number; revenue: number; before: number; after: number; afterRows: number; planning: number }
interface ErpMonth { periodCode: string; revenue: number; marginBeforeCet: number; marginAfterCet: number; hoursBilled: number; erpRows: number }
const ACTIONS = { visite: "Visites", phoning: "Phoning", mailing: "Mailing", rdv: "Rendez-vous" } as const;
type ActionKind = keyof typeof ACTIONS;
interface ActivityItem { period_code: string; action_type: ActionKind; done: number; target: number | null }
interface FinanceDetails {
  commissions: { period_code: string; commission: number }[];
  erpMonths: ErpMonth[];
  activity?: ActivityItem[];
  estimatePeriod?: string;
  commissionEstimateInputs?: CommissionEstimateInput[];
}
const SERIES = { objective: "#263449", planning: "#b45309", actual: "#047857" };
export const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const currency = (value: number) => value.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const emptyRows = (): MonthSummary[] => MONTHS.map((_, index) => ({ objectiveRows: 0, forecastRows: 0, planningRows: 0, hoursRows: 0, comparisonRows: 0, commissionRows: 0, previousRows: 0, month: index + 1, objectiveCa: 0, objectiveMargin: 0, forecastCa: 0, forecastMargin: 0, planningEstimateCa: 0, planningEstimateMargin: 0, actualCa: 0, actualMargin: 0, marginBeforeCet: 0, marginAfterCet: 0, afterCetRows: 0, hoursBilled: 0, previousYearCa: 0, prime: 0, clients: new Set<string>(), marginReferences: new Set<string>(), confirmed: false, actualRows: 0, confirmedRows: 0 }));

interface CommissionDetail {
  period_code: string;
  etablissement_id: string;
  nom: string;
  chiffre_affaires: number;
  marge: number;
  prime_taux: number | null;
  prime_montant: number;
  prime_beneficiaire_id: string | null;
}

export function FinancialReportingSection({ year, month, tab, revision }: { year: number; month: string; tab: FinancialTab; revision: number }) {
  const { currentRole, currentUserId, selectedUserId, selectedUserLabel, users } = useUserView();
  const [rows, setRows] = useState<MonthSummary[]>(emptyRows);
  const [agencyMonths, setAgencyMonths] = useState<AgencyMonth[]>([]);
  const [erpMonths, setErpMonths] = useState<ErpMonth[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [estimatePeriod, setEstimatePeriod] = useState("");
  const [estimateInputs, setEstimateInputs] = useState<CommissionEstimateInput[]>([]);
  const [chartMode, setChartMode] = useState<"month" | "total">("month");
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [commissionDetails, setCommissionDetails] = useState<CommissionDetail[] | null>(null);
  const [commissionDetailsError, setCommissionDetailsError] = useState(false);
  const [openCommissionPeriod, setOpenCommissionPeriod] = useState<string | null>(null);
  const sequence = useRef(0);
  const commissionDetailsKey = useRef("");
  const isAdmin = currentRole === "admin";
  const activeUserId = isAdmin ? portfolioCommercialId(selectedUserId) : currentUserId;
  const showErp = isAdmin && selectedUserId === "tous";
  const validYear = Number.isInteger(year) && year >= 2020 && year <= 2100;

  const load = useCallback(async () => {
    const request = ++sequence.current;
    setLoadState("loading");
    setRows(emptyRows());
    setErpMonths([]);
    setAgencyMonths([]);
    if ((!activeUserId && !showErp) || !validYear) return;
    const start = `${year}-01`;
    const end = `${year}-12`;
    const previousStart = `${year - 1}-01`;
    const previousEnd = `${year - 1}-12`;
    let targets = supabase.from("objectifs_financiers").select("user_id, period_code, objectif_ca, objectif_marge, reference_marge").gte("period_code", start).lte("period_code", end);
    let forecasts = supabase.from("previsions_clients").select("user_id, period_code, chiffre_affaires_previsionnel, marge_previsionnelle, chiffre_affaires_estime_planning, marge_estimee_planning, planning_synced_at").gte("period_code", start).lte("period_code", end);
    let actuals = supabase.from("performances_clients").select("user_id, period_code, etablissement_id, chiffre_affaires, marge, marge_apres_cet, heures_facturees, statut_cloture").gte("period_code", start).lte("period_code", end);
    const finance = supabase.rpc("crm_reporting_finance_v1", { p_year: year, p_user_id: activeUserId });
    let previousActuals = supabase.from("performances_clients").select("period_code, chiffre_affaires, statut_cloture").gte("period_code", previousStart).lte("period_code", previousEnd);
    if (activeUserId) { targets = targets.eq("user_id", activeUserId); forecasts = forecasts.eq("user_id", activeUserId); actuals = actuals.eq("user_id", activeUserId); previousActuals = previousActuals.eq("user_id", activeUserId); }
    else previousActuals = previousActuals.not("user_id", "is", null);
    try {
      const [targetRows, forecastRows, actualRows, financeResult, previousRows] = await Promise.all([
        readPortfolioPages((from, to) => targets.order("id").range(from, to)),
        readPortfolioPages((from, to) => forecasts.order("id").range(from, to)),
        readPortfolioPages((from, to) => actuals.order("id").range(from, to)),
        finance,
        readPortfolioPages((from, to) => previousActuals.order("id").range(from, to)),
      ]);
      if (request !== sequence.current) return;
      if (financeResult.error || !financeResult.data) throw financeResult.error;

    const financeDetails = financeResult.data as unknown as FinanceDetails;
    setErpMonths(financeDetails.erpMonths);
    setActivity(financeDetails.activity ?? []);
    setEstimatePeriod(financeDetails.estimatePeriod ?? "");
    setEstimateInputs(financeDetails.commissionEstimateInputs ?? []);
    const next = emptyRows();
    const agencyByPeriod = new Map<string, AgencyMonth>();
    const agencyMonth = (periodCode: string) => {
      const current = agencyByPeriod.get(periodCode);
      if (current) return current;
      const created = { periodCode, actualRows: 0, planningRows: 0, revenue: 0, before: 0, after: 0, afterRows: 0, planning: 0 };
      agencyByPeriod.set(periodCode, created);
      return created;
    };
    const marginReferenceByUserPeriod = new Map<string, string>();
    for (const item of targetRows) { const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { const reference = item.reference_marge ?? "avant_cet"; row.objectiveRows++; row.objectiveCa += Number(item.objectif_ca); row.objectiveMargin += Number(item.objectif_marge); row.marginReferences.add(reference); marginReferenceByUserPeriod.set(`${item.user_id}|${item.period_code}`, reference); } }
    for (const item of forecastRows) {
      if (item.user_id === null) {
        if (item.planning_synced_at) {
          const agency = agencyMonth(item.period_code);
          agency.planningRows++;
          agency.planning += Number(item.chiffre_affaires_estime_planning);
        }
        continue;
      }
      const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { row.forecastRows++; row.forecastCa += Number(item.chiffre_affaires_previsionnel); row.forecastMargin += Number(item.marge_previsionnelle); if (item.planning_synced_at) { row.planningRows++; row.planningEstimateCa += Number(item.chiffre_affaires_estime_planning); row.planningEstimateMargin += Number(item.marge_estimee_planning); } } }
    for (const item of actualRows) {
      if (item.user_id === null) {
        if (item.statut_cloture === "confirme") {
          const agency = agencyMonth(item.period_code);
          agency.actualRows++;
          agency.revenue += Number(item.chiffre_affaires);
          agency.before += Number(item.marge);
          if (item.marge_apres_cet !== null) {
            agency.after += Number(item.marge_apres_cet);
            agency.afterRows++;
          }
        }
        continue;
      }
      const row = next[Number(item.period_code.slice(5, 7)) - 1];
      if (!row) continue;
      row.actualRows++;
      if (item.statut_cloture !== "confirme") continue;
      const reference = marginReferenceByUserPeriod.get(`${item.user_id}|${item.period_code}`) ?? "avant_cet";
      row.marginReferences.add(reference);
      row.confirmedRows++;
      row.actualCa += Number(item.chiffre_affaires);
      if (reference !== "apres_cet" || item.marge_apres_cet != null) row.comparisonRows++;
      row.actualMargin += Number(reference === "apres_cet" ? item.marge_apres_cet ?? 0 : item.marge);
      row.marginBeforeCet += Number(item.marge);
      if (item.marge_apres_cet !== null) {
        row.marginAfterCet += Number(item.marge_apres_cet);
        row.afterCetRows++;
      }
      if (item.heures_facturees != null) row.hoursRows++;
      row.hoursBilled += Number(item.heures_facturees ?? 0);
      row.clients.add(item.etablissement_id);
    }
    for (const item of financeDetails.commissions) { const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { row.commissionRows++; row.prime += Number(item.commission ?? 0); } }
    for (const item of previousRows) { if (item.statut_cloture !== "confirme") continue; const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { row.previousRows++; row.previousYearCa += Number(item.chiffre_affaires); } }
    for (const row of next) row.confirmed = row.actualRows > 0 && row.actualRows === row.confirmedRows;
    setRows(next);
    setAgencyMonths([...agencyByPeriod.values()]);
    setLoadState("ready");
    } catch {
      if (request === sequence.current) setLoadState("error");
    }
  }, [activeUserId, showErp, validYear, year]);

  useEffect(() => { void load(); }, [load, revision]);

  useEffect(() => {
    if (tab !== "commissions" || !validYear || (!activeUserId && !showErp)) return;
    const key = `${year}:${activeUserId ?? "all"}`;
    if (commissionDetailsKey.current === key) return;
    let cancelled = false;
    setCommissionDetails(null);
    setCommissionDetailsError(false);
    setOpenCommissionPeriod(null);
    void (async () => {
      try {
        const rows = await readPortfolioPages<CommissionDetail>((from, to) =>
          supabase.rpc("crm_commission_details_v1", { p_year: year, p_user_id: activeUserId }).range(from, to));
        if (cancelled) return;
        commissionDetailsKey.current = key;
        setCommissionDetails(rows);
      } catch (error) {
        console.error("Impossible de charger le détail des primes", error);
        if (!cancelled) setCommissionDetailsError(true);
      }
    })();
    return () => { cancelled = true; };
  }, [tab, year, activeUserId, showErp, validYear]);

  const visible = month ? rows.filter((row) => row.month === Number(month)) : rows;
  const erp = month ? erpMonths.filter((item) => item.periodCode === `${year}-${month}`) : erpMonths;
  const agency = agencyMonths.filter((item) => !month || item.periodCode === `${year}-${month}`);
  const agencySum = (field: NumericField<AgencyMonth>) => agency.reduce((total, item) => total + item[field], 0);
  const sum = (field: NumericField<MonthSummary>) => visible.reduce((total, row) => total + row[field], 0);
  const confirmed = sum("confirmedRows");
  const actual = sum("actualCa");
  const target = sum("objectiveCa");
  const beforeCet = sum("marginBeforeCet");
  const afterCetComplete = confirmed > 0 && sum("afterCetRows") === confirmed;
  const comparedMarginComplete = confirmed > 0 && sum("comparisonRows") === confirmed;
  const progress = confirmed > 0 && target > 0 ? Math.round(actual / target * 100) : null;
  const previous = sum("previousYearCa");
  const scope = showErp ? "Résultats attribués · Tous les commerciaux" : `Résultats individuels · ${selectedUserLabel}`;
  const plan = (value: number, rowsWithPlanning: number) => planningLabel(rowsWithPlanning ? value : null, currency);
  const scopePeriod = month ? `${year}-${month}` : "";
  const periodStatus = (row: MonthSummary) => {
    const period = `${year}-${String(row.month).padStart(2, "0")}`;
    if (row.confirmed) return "Clôturé";
    if (period === estimatePeriod) return "Mois en cours";
    if (estimatePeriod && period > estimatePeriod) return "À venir";
    return row.actualRows ? "Clôture partielle" : "Non clôturé";
  };
  const showEstimate = estimatePeriod.startsWith(`${year}-`) && (!scopePeriod || scopePeriod === estimatePeriod);
  const estimated = estimateInputs.map((input) => ({ ...input, amount: estimateCommission(input) }));
  const estimable = estimated.filter((input) => input.amount !== null);
  let cumulativeObjective = 0;
  let cumulativePlanning = 0;
  let cumulativeActual = 0;
  const chartData = visible.map((row) => {
    cumulativeObjective += row.objectiveCa;
    cumulativePlanning += row.planningEstimateCa;
    cumulativeActual += row.actualCa;
    return {
      month: MONTHS[row.month - 1].slice(0, 3),
      objectif: row.objectiveRows ? (chartMode === "total" ? cumulativeObjective : row.objectiveCa) : null,
      planning: row.planningRows ? (chartMode === "total" ? cumulativePlanning : row.planningEstimateCa) : null,
      reel: row.confirmedRows ? (chartMode === "total" ? cumulativeActual : row.actualCa) : null,
    };
  });
  const currentMonthLabel = estimatePeriod.startsWith(`${year}-`) ? MONTHS[Number(estimatePeriod.slice(5, 7)) - 1] : "";
  const reel = (value: number, confirmedRows: number) => confirmedRows > 0 ? currency(value) : "Non clôturé";
  const validatedMonths = rows.filter((row) => row.commissionRows > 0);
  const lastValidated = validatedMonths.at(-1);
  const concernedClients = new Set<string>();
  for (const row of validatedMonths) row.clients.forEach((id) => concernedClients.add(id));

  const erpTotal = erp.reduce((total, m) => ({
    revenue: total.revenue + m.revenue, before: total.before + m.marginBeforeCet,
    after: total.after + m.marginAfterCet, hours: total.hours + m.hoursBilled,
    lines: total.lines + m.erpRows,
  }), { revenue: 0, before: 0, after: 0, hours: 0, lines: 0 });

  void showEstimate;
  void estimated;
  void estimable;

  if (!validYear) return <p role="status" className="text-sm text-slate-600">Saisissez une année comprise entre 2020 et 2100.</p>;
  if (loadState === "loading") return <p role="status" className="rounded-xl border bg-white p-4 text-sm text-slate-600">Chargement des données financières…</p>;
  if (loadState === "error") return <Card><CardContent className="space-y-3 p-5">
    <p role="alert">Impossible de charger le pilotage financier.</p>
    <Button variant="outline" onClick={() => void load()}>Réessayer</Button>
  </CardContent></Card>;

  return (
    <section className="space-y-5">
      {tab !== "commissions" && <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-700">{scope}</h2>
        {month && visible[0] && <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">{periodStatus(visible[0])}</span>}
      </div>}
      {tab === "summary" && <>
        {showErp && <Card><CardContent className="p-5">
          <h2 className="text-lg font-semibold">Global ERP agence</h2>
          <p className="mb-4 mt-1 text-sm text-slate-600">Tous les établissements, y compris les lignes sans liaison CRM ou sans commercial.</p>
          {erp.length ? <FinanceMetrics items={[
            ["CA HT", currency(erpTotal.revenue)], ["Marge avant CET", currency(erpTotal.before)],
            ["Marge après CET", currency(erpTotal.after)], ["Heures facturées", hours(erpTotal.hours)],
            ["Lignes ERP", String(erpTotal.lines)],
          ]} /> : <p className="text-sm text-slate-600">Aucun total ERP agence reçu sur cette période.</p>}
        </CardContent></Card>}
        <Card><CardContent className="space-y-4 p-5">
          <h2 className="text-lg font-semibold">Chiffre d’affaires et objectifs</h2>
          <FinanceMetrics items={[
            ["Objectif de CA", money(target, sum("objectiveRows"))],
            ["CA planning", plan(sum("planningEstimateCa"), sum("planningRows"))],
            ["Réalisé confirmé", money(actual, confirmed)],
            ["Progression", progress === null ? "—" : `${progress} %`],
            ["Écart à l’objectif", progress === null ? "—" : currency(actual - target)],
            ["Marge réelle avant CET", money(beforeCet, confirmed)],
            ["Taux de marge", actual > 0 ? percent(beforeCet / actual) : "—"],
            ["Écart à N−1", confirmed && sum("previousRows") ? currency(actual - previous) : "—"],
          ]} />
          {!month && chartData.some((row) => row.objectif !== null || row.planning !== null || row.reel !== null) && <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Comparatif du chiffre d’affaires</h3>
              <div className="flex gap-1 rounded-lg bg-slate-100 p-1" aria-label="Mode du graphique">
                <Button size="sm" variant={chartMode === "month" ? "default" : "ghost"} aria-pressed={chartMode === "month"} onClick={() => setChartMode("month")}>Par mois</Button>
                <Button size="sm" variant={chartMode === "total" ? "default" : "ghost"} aria-pressed={chartMode === "total"} onClick={() => setChartMode("total")}>Cumul annuel</Button>
              </div>
            </div>
            <div className="h-64 min-w-0" aria-label="Comparatif du chiffre d’affaires">
              <ResponsiveContainer width="100%" height="100%">{chartMode === "total" ? <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="month" /><YAxis tickFormatter={axisCurrency} />
                <Tooltip formatter={(value) => currency(Number(value))} /><Legend />
                <Line dataKey="objectif" name="Objectif" stroke={SERIES.objective} strokeWidth={2} connectNulls />
                <Line dataKey="planning" name="Planning" stroke={SERIES.planning} strokeWidth={2} connectNulls />
                <Line dataKey="reel" name="Réalisé confirmé" stroke={SERIES.actual} strokeWidth={2} connectNulls />
              </LineChart> : <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="month" /><YAxis tickFormatter={axisCurrency} />
                <Tooltip formatter={(value) => currency(Number(value))} /><Legend />
                <Bar dataKey="objectif" name="Objectif" fill={SERIES.objective} />
                <Bar dataKey="planning" name="Planning" fill={SERIES.planning} />
                <Bar dataKey="reel" name="Réalisé confirmé" fill={SERIES.actual} />
              </BarChart>}</ResponsiveContainer>
            </div>
          </>}
        </CardContent></Card>
      </>}
      {showErp && (tab === "summary" || tab === "actual" || tab === "forecast") && <FinanceTable
        title="Portefeuille Agence"
        headings={["Portefeuille", "CA planning", "CA HT confirmé", "Marge avant CET", "Marge après CET"]}
        rows={[["Agence", plan(agencySum("planning"), agencySum("planningRows")),
          money(agencySum("revenue"), agencySum("actualRows")), money(agencySum("before"), agencySum("actualRows")),
          money(agencySum("after"), agencySum("afterRows") > 0 && agencySum("afterRows") === agencySum("actualRows"))]]}
        description="Établissements rattachés directement à l’Agence. Les réels figurent déjà dans le global ERP." />}
      {tab === "forecast" && <FinanceTable title="Objectifs et prévisionnel" headings={["Période", "Objectif CA", "Objectif marge", "CA prévisionnel", "Marge prévisionnelle", "CA planning agence"]}
        rows={visible.map((row) => [MONTHS[row.month - 1], money(row.objectiveCa, row.objectiveRows), money(row.objectiveMargin, row.objectiveRows),
          money(row.forecastCa, row.forecastRows), money(row.forecastMargin, row.forecastRows), plan(row.planningEstimateCa, row.planningRows)])}
        emphasize={currentMonthLabel}
        total={[money(sum("objectiveCa"), sum("objectiveRows")), money(sum("objectiveMargin"), sum("objectiveRows")),
          money(sum("forecastCa"), sum("forecastRows")), money(sum("forecastMargin"), sum("forecastRows")), plan(sum("planningEstimateCa"), sum("planningRows"))]}
        description="Le prévisionnel commercial est saisi dans le CRM. Le planning agence reste une estimation séparée, jamais additionnée au prévisionnel." />}
      {tab === "actual" && <>
        <FinanceMetrics items={[
          ["CA HT confirmé", money(actual, confirmed)], ["Marge avant CET", money(beforeCet, confirmed)],
          ["Marge après CET", money(sum("marginAfterCet"), afterCetComplete)], ["Taux avant CET", actual > 0 ? `${(beforeCet / actual * 100).toFixed(1)} %` : "—"],
          ["Heures facturées", sum("hoursRows") ? hours(sum("hoursBilled")) : "—"],
        ]} />
        {(!month || !confirmed) && <FinanceTable title="Réels confirmés" headings={["Période", "Statut", "CA HT", "Marge avant CET", "Marge après CET", "Heures", "Clients"]}
          emphasize={currentMonthLabel}
          rows={visible.map((row) => [MONTHS[row.month - 1], periodStatus(row), reel(row.actualCa, row.confirmedRows), reel(row.marginBeforeCet, row.confirmedRows),
            row.confirmedRows > 0 && row.afterCetRows === row.confirmedRows ? currency(row.marginAfterCet) : "Non clôturé",
            row.hoursRows ? hours(row.hoursBilled) : "—", row.confirmedRows ? String(row.clients.size) : "—"])}
          total={["", reel(actual, confirmed), reel(beforeCet, confirmed),
            afterCetComplete ? currency(sum("marginAfterCet")) : "Non clôturé",
            sum("hoursRows") ? hours(sum("hoursBilled")) : "—", "—"]} />}
        {sum("objectiveRows") > 0 && <p className="text-sm text-slate-600">Écart à l’objectif de marge selon la référence définie par la direction. <strong>{comparedMarginComplete ? currency(sum("actualMargin") - sum("objectiveMargin")) : "—"}</strong></p>}
      </>}
      {tab === "activity" && <ActivityOverview activity={activity} year={year} month={month} emphasize={currentMonthLabel} />}
      {tab === "commissions" && <>
        <Card className="border border-slate-200 shadow-none"><CardContent className="space-y-3 p-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{showErp ? "Primes des commerciaux" : isAdmin ? `Primes · ${selectedUserLabel}` : "Mes primes"}</h2>
            <p className="mt-1 text-sm text-slate-600">
              {isAdmin
                ? "Primes validées, calculées sur la marge avant CET des clients apportés."
                : "Primes validées, calculées sur la marge avant CET de vos clients apportés."}
            </p>
          </div>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-700">
            <span>Primes validées de l'année <strong className="tabular-nums">{money(rows.reduce((total, row) => total + row.prime, 0), rows.some((row) => row.commissionRows))}</strong></span>
            <span aria-hidden className="text-slate-300">·</span>
            <span>Dernier mois validé <strong>{lastValidated ? MONTHS[lastValidated.month - 1] : "—"}</strong></span>
            <span aria-hidden className="text-slate-300">·</span>
            <span>Nombre de clients concernés <strong className="tabular-nums">{validatedMonths.length ? String(concernedClients.size) : "—"}</strong></span>
          </p>
        </CardContent></Card>
        {sum("commissionRows") > 0 && <CommissionMonthTable
          rows={visible.filter((row) => row.commissionRows)}
          year={year}
          emphasize={currentMonthLabel}
          total={currency(visible.filter((row) => row.commissionRows).reduce((total, row) => total + row.prime, 0))}
          details={commissionDetails}
          detailsError={commissionDetailsError}
          openPeriod={openCommissionPeriod}
          onToggle={(period) => setOpenCommissionPeriod((current) => current === period ? null : period)}
          showCommercial={showErp}
          commercialName={(id) => users.find((user) => user.id === id)?.label ?? "Sans commercial"}
        />}
      </>}
    </section>
  );
}

type NumericField<T> = { [K in keyof T]: T[K] extends number ? K : never }[keyof T];
const axisCurrency = (value: number) => `${Math.round(value / 1000)} k€`;
const percent = (value: number) => value.toLocaleString("fr-FR", { style: "percent", maximumFractionDigits: 1 });
const money = (value: number, available: number | boolean) => available ? currency(value) : "—";
const hours = (value: number) => `${value.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} h`;

function CommissionMonthTable({ rows, year, emphasize, total, details, detailsError, openPeriod, onToggle, showCommercial, commercialName }: {
  rows: MonthSummary[];
  year: number;
  emphasize: string;
  total: string;
  details: CommissionDetail[] | null;
  detailsError: boolean;
  openPeriod: string | null;
  onToggle: (period: string) => void;
  showCommercial: boolean;
  commercialName: (id: string | null) => string;
}) {
  const detailHeadings = ["Client", ...(showCommercial ? ["Commercial"] : []), "CA", "Marge avant CET", "Taux", "Prime"];
  return <Card className="overflow-hidden border border-slate-200 shadow-none">
    <div className="border-b border-slate-200 px-4 py-3">
      <h2 className="text-sm font-semibold text-slate-900">Primes validées par mois</h2>
    </div>
    <CardContent className="p-0">
      <div className="overflow-x-auto">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th scope="col" className="px-3 py-2 text-left text-xs font-medium">Mois</th>
              <th scope="col" className="px-3 py-2 text-right text-xs font-medium">Montant</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row) => {
              const period = `${year}-${String(row.month).padStart(2, "0")}`;
              const label = MONTHS[row.month - 1];
              const open = openPeriod === period;
              const lines = (details ?? []).filter((line) => line.period_code === period);
              const primeTotal = lines.reduce((sum, line) => sum + Number(line.prime_montant), 0);
              const revenueTotal = lines.reduce((sum, line) => sum + Number(line.chiffre_affaires), 0);
              const marginTotal = lines.reduce((sum, line) => sum + Number(line.marge), 0);
              return <Fragment key={period}>
                <tr className={label === emphasize ? "bg-[#F8FAFC] font-medium shadow-[inset_2px_0_0_#1F2937]" : undefined}>
                  <th scope="row" className="px-3 py-2 text-left font-medium text-slate-900">
                    <button type="button" className="text-left hover:text-[#840404]" aria-expanded={open} onClick={() => onToggle(period)}>
                      {label}
                    </button>
                  </th>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-800">{currency(row.prime)}</td>
                </tr>
                {open && <tr>
                  <td colSpan={2} className="bg-slate-50 px-3 py-3">
                    {detailsError && <p role="alert" className="text-sm text-slate-700">Le détail des primes n’a pas pu être chargé.</p>}
                    {!detailsError && details === null && <p role="status" className="text-sm text-slate-600">Chargement du détail…</p>}
                    {!detailsError && details !== null && lines.length === 0 && <p className="text-sm text-slate-600">Aucune ligne de prime pour ce mois.</p>}
                    {!detailsError && details !== null && lines.length > 0 && <table className="w-full min-w-max text-sm">
                      <thead>
                        <tr>{detailHeadings.map((heading, index) => <th key={heading} scope="col" className={index < (showCommercial ? 2 : 1) ? "px-2 py-1.5 text-left text-xs font-medium text-slate-500" : "px-2 py-1.5 text-right text-xs font-medium text-slate-500"}>{heading}</th>)}</tr>
                      </thead>
                      <tbody>
                        {lines.map((line, index) => <tr key={`${line.etablissement_id}-${line.prime_beneficiaire_id ?? "none"}-${index}`} className="border-t border-slate-200">
                          <td className="px-2 py-1.5 text-left text-slate-900">{line.nom || "Établissement"}</td>
                          {showCommercial && <td className="px-2 py-1.5 text-left text-slate-700">{commercialName(line.prime_beneficiaire_id)}</td>}
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-800">{currency(Number(line.chiffre_affaires))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-800">{currency(Number(line.marge))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-800">{line.prime_taux === null ? "—" : percent(Number(line.prime_taux))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-900">{currency(Number(line.prime_montant))}</td>
                        </tr>)}
                      </tbody>
                      <tfoot>
                        <tr className="border-t border-slate-300 font-semibold">
                          <td className="px-2 py-1.5 text-left text-slate-900">Total</td>
                          {showCommercial && <td />}
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-900">{currency(revenueTotal)}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-900">{currency(marginTotal)}</td>
                          <td />
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-900">{currency(primeTotal)}</td>
                        </tr>
                      </tfoot>
                    </table>}
                  </td>
                </tr>}
              </Fragment>;
            })}
            <tr className="border-t border-slate-200 bg-slate-50 font-semibold">
              <th scope="row" className="px-3 py-2 text-left text-slate-900">Total</th>
              <td className="px-3 py-2 text-right tabular-nums text-slate-900">{total}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </CardContent>
  </Card>;
}

function FinanceMetrics({ items }: { items: [string, string][] }) {
  return <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-2.5">
    {items.map(([label, value]) => <div key={label} className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-3">
      <dt className="text-xs font-medium text-slate-600">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-slate-950">{value}</dd>
    </div>)}
  </dl>;
}

function FinanceTable({ title, headings, rows, description, emphasize, total }: { title: string; headings: string[]; rows: string[][]; description?: string; emphasize?: string; total?: string[] }) {
  return <Card className="overflow-hidden border border-slate-200 shadow-none">
    <div className="border-b border-slate-200 px-4 py-3">
      <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
      {description && <p className="mt-1 text-xs text-slate-500">{description}</p>}
    </div>
    <CardContent className="p-0">
    <div className="overflow-x-auto">
      <table className="w-full min-w-max text-sm">
        <thead className="bg-slate-50 text-slate-500"><tr>{headings.map((label, index) => <th key={label} scope="col" className={index === 0 ? "px-3 py-2 text-left text-xs font-medium" : "px-3 py-2 text-right text-xs font-medium"}>{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{rows.map(([label, ...cells], index) => <tr key={`${label}-${index}`} className={label === emphasize ? "bg-[#F8FAFC] font-medium shadow-[inset_2px_0_0_#1F2937]" : undefined}>
          <th scope="row" className="px-3 py-2 text-left font-medium text-slate-900">{label}</th>
          {cells.map((value, cellIndex) => <td className="px-3 py-2 text-right tabular-nums text-slate-800" key={headings[cellIndex + 1]}>{value}</td>)}
        </tr>)}
        {total && <tr className="border-t border-slate-200 bg-slate-50 font-semibold">
          <th scope="row" className="px-3 py-2 text-left text-slate-900">Total</th>
          {total.map((value, index) => <td className="px-3 py-2 text-right tabular-nums text-slate-900" key={headings[index + 1] ?? index}>{value}</td>)}
        </tr>}
        </tbody>
      </table>
    </div>
  </CardContent></Card>;
}

function ActivityOverview({ activity, year, month, emphasize }: { activity: ActivityItem[]; year: number; month: string; emphasize?: string }) {
  const kinds = Object.keys(ACTIONS) as ActionKind[];
  const byMonth = new Map(activity.map((item) => [`${item.period_code}|${item.action_type}`, item]));
  const periods = MONTHS.map((label, index) => ({ label, month: String(index + 1).padStart(2, "0") }))
    .filter((period) => !month || period.month === month);
  const items = (period: string) => kinds.map((kind) => byMonth.get(`${year}-${period}|${kind}`));
  const totals = kinds.map((kind) => {
    const values = periods.map((period) => byMonth.get(`${year}-${period.month}|${kind}`));
    const done = values.reduce((total, value) => total + (value?.done ?? 0), 0);
    const target = values.reduce((total, value) => total + (value?.target ?? 0), 0);
    return [ACTIONS[kind], values.some((value) => value?.target != null) ? `${done} / ${target}` : `${done} · sans objectif`] as [string, string];
  });
  const monthly = periods.map((period) => {
    const values = items(period.month);
    return {
      month: period.label.slice(0, 3),
      done: values.reduce((total, value) => total + (value?.done ?? 0), 0),
      target: values.some((value) => value?.target != null) ? values.reduce((total, value) => total + (value?.target ?? 0), 0) : null,
    };
  });
  return <section className="space-y-4">
    <FinanceMetrics items={totals} />
    {!month && monthly.some((period) => period.done || period.target !== null) && <Card><CardContent className="space-y-3 p-4">
      <h2 className="text-sm font-semibold">Actions par mois</h2>
      <div className="h-56 min-w-0"><ResponsiveContainer width="100%" height="100%"><BarChart data={monthly}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="month" /><YAxis allowDecimals={false} />
        <Tooltip /><Legend /><Bar dataKey="target" name="Objectifs" fill={SERIES.objective} /><Bar dataKey="done" name="Actions réalisées" fill={SERIES.actual} />
      </BarChart></ResponsiveContainer></div>
    </CardContent></Card>}
    <FinanceTable title="Actions réalisées et objectifs" headings={["Période", ...kinds.map((kind) => ACTIONS[kind])]}
      description="Chaque cellule indique les actions réalisées et l’objectif quand il est renseigné. Le prévisionnel n’est pas additionné à ces actions."
      emphasize={emphasize}
      rows={periods.map((period) => [period.label, ...items(period.month).map((value) => value?.target != null ? `${value.done} / ${value.target}` : `${value?.done ?? 0} / —`)])}
      total={totals.map(([, value]) => value)} />
  </section>;
}
