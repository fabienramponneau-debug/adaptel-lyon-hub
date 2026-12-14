import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { SectionPanel } from "@/components/premium";
import { Building2, Coins, Target } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUserView } from "@/contexts/UserViewContext";
import { portfolioCommercialId, readPortfolioPages } from "@/lib/portfolio";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { dansPerimetre, estAgence, libellePerimetre, lireBudgetAgence, objectifApplicable, type Perimetre } from "@/lib/perimetre";
import { estimateCommission, planningLabel, type CommissionEstimateInput } from "@/lib/reporting-finance";

export type FinancialTab = "summary" | "forecast" | "actual" | "activity" | "commissions";

interface MonthSummary { objectiveRows: number; forecastRows: number; planningRows: number; hoursRows: number; comparisonRows: number; commissionRows: number; previousRows: number; month: number; objectiveCa: number; objectiveMargin: number; forecastCa: number; forecastMargin: number; planningEstimateCa: number; planningEstimateMargin: number; actualCa: number; actualMargin: number; marginBeforeCet: number; marginAfterCet: number; afterCetRows: number; hoursBilled: number; previousYearCa: number; prime: number; clients: Set<string>; marginReferences: Set<string>; confirmed: boolean; actualRows: number; confirmedRows: number }
interface AgencyMonth { periodCode: string; actualRows: number; planningRows: number; revenue: number; before: number; after: number; afterRows: number; planning: number }
interface ActualRow { user_id: string | null; period_code: string; etablissement_id: string; chiffre_affaires: number; marge: number; marge_apres_cet: number | null; heures_facturees: number | null; statut_cloture: string; establishment: { is_agency: boolean } | null }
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
const SERIES = { objective: "#94A3B8", planning: "#F0A24B", actual: "#2E7D52" };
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

export function FinancialReportingSection({ year, month, tab, revision, perimetre }: { year: number; month: string; tab: FinancialTab; revision: number; perimetre: Perimetre }) {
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
  const teamView = isAdmin && selectedUserId === "tous";
  const showErp = teamView && perimetre.type === "agence";
  const validYear = Number.isInteger(year) && year >= 2020 && year <= 2100;

  const load = useCallback(async () => {
    const request = ++sequence.current;
    setLoadState("loading");
    setRows(emptyRows());
    setErpMonths([]);
    setAgencyMonths([]);
    if ((!activeUserId && !teamView) || !validYear) return;
    const start = `${year}-01`;
    const end = `${year}-12`;
    const previousStart = `${year - 1}-01`;
    const previousEnd = `${year - 1}-12`;
    let targets = supabase.from("objectifs_financiers").select("user_id, period_code, objectif_ca, objectif_marge, reference_marge").gte("period_code", start).lte("period_code", end);
    let forecasts = supabase.from("previsions_clients").select("user_id, period_code, chiffre_affaires_previsionnel, marge_previsionnelle, chiffre_affaires_estime_planning, marge_estimee_planning, planning_synced_at, establishment:establishments!previsions_clients_etablissement_id_fkey(is_agency)").gte("period_code", start).lte("period_code", end);
    let actuals = supabase.from("performances_clients").select("user_id, period_code, etablissement_id, chiffre_affaires, marge, marge_apres_cet, heures_facturees, statut_cloture, establishment:establishments!performances_clients_etablissement_id_fkey(is_agency)").gte("period_code", start).lte("period_code", end);
    const finance = supabase.rpc("crm_reporting_finance_v1", { p_year: year, p_user_id: activeUserId });
    let previousActuals = supabase.from("performances_clients").select("user_id, period_code, chiffre_affaires, statut_cloture, establishment:establishments!performances_clients_etablissement_id_fkey(is_agency)").gte("period_code", previousStart).lte("period_code", previousEnd);
    if (activeUserId) { targets = targets.eq("user_id", activeUserId); forecasts = forecasts.eq("user_id", activeUserId); actuals = actuals.eq("user_id", activeUserId); previousActuals = previousActuals.eq("user_id", activeUserId); }
    try {
      const [targetRows, forecastRows, actualRows, financeResult, previousRows, budgetRows] = await Promise.all([
        readPortfolioPages((from, to) => targets.order("id").range(from, to)),
        readPortfolioPages((from, to) => forecasts.order("id").range(from, to)),
        readPortfolioPages<ActualRow>((from, to) => actuals.order("id").range(from, to)),
        finance,
        readPortfolioPages((from, to) => previousActuals.order("id").range(from, to)),
        perimetre.type === "agence" ? lireBudgetAgence(supabase, start, end) : Promise.resolve([]),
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
    for (const item of budgetRows) { const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { row.objectiveRows++; row.objectiveCa += Number(item.objectif_ca ?? 0); row.objectiveMargin += Number(item.objectif_marge ?? 0); row.marginReferences.add("avant_cet"); } }
    for (const item of objectifApplicable(perimetre) ? targetRows : []) { const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { const reference = item.reference_marge ?? "avant_cet"; row.objectiveRows++; row.objectiveCa += Number(item.objectif_ca); row.objectiveMargin += Number(item.objectif_marge); row.marginReferences.add(reference); marginReferenceByUserPeriod.set(`${item.user_id}|${item.period_code}`, reference); } }
    for (const item of forecastRows) {
      if (estAgence(item) && item.planning_synced_at) {
        const agency = agencyMonth(item.period_code);
        agency.planningRows++;
        agency.planning += Number(item.chiffre_affaires_estime_planning);
      }
      if (!dansPerimetre(perimetre, item)) continue;
      const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { row.forecastRows++; row.forecastCa += Number(item.chiffre_affaires_previsionnel); row.forecastMargin += Number(item.marge_previsionnelle); if (item.planning_synced_at) { row.planningRows++; row.planningEstimateCa += Number(item.chiffre_affaires_estime_planning); row.planningEstimateMargin += Number(item.marge_estimee_planning); } } }
    for (const item of actualRows) {
      if (estAgence(item) && item.statut_cloture === "confirme") {
        const agency = agencyMonth(item.period_code);
        agency.actualRows++;
        agency.revenue += Number(item.chiffre_affaires);
        agency.before += Number(item.marge);
        if (item.marge_apres_cet !== null) {
          agency.after += Number(item.marge_apres_cet);
          agency.afterRows++;
        }
      }
      if (!dansPerimetre(perimetre, item)) continue;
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
    for (const item of previousRows) { if (item.statut_cloture !== "confirme" || !dansPerimetre(perimetre, item)) continue; const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { row.previousRows++; row.previousYearCa += Number(item.chiffre_affaires); } }
    for (const row of next) row.confirmed = row.actualRows > 0 && row.actualRows === row.confirmedRows;
    setRows(next);
    setAgencyMonths([...agencyByPeriod.values()]);
    setLoadState("ready");
    } catch {
      if (request === sequence.current) setLoadState("error");
    }
  }, [activeUserId, teamView, validYear, year, perimetre]);

  useEffect(() => { void load(); }, [load, revision]);

  useEffect(() => {
    if (tab !== "commissions" || !validYear || (!activeUserId && !teamView)) return;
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
  }, [tab, year, activeUserId, teamView, validYear]);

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
  const scope = libellePerimetre(perimetre, selectedUserLabel);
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
  const currentMonthLabel = estimatePeriod.startsWith(`${year}-`) ? MONTHS[Number(estimatePeriod.slice(5, 7)) - 1] : "";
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
  const erpTotal = erp.reduce((total, m) => ({
    revenue: total.revenue + m.revenue, before: total.before + m.marginBeforeCet,
    after: total.after + m.marginAfterCet, hours: total.hours + m.hoursBilled,
    lines: total.lines + m.erpRows,
  }), { revenue: 0, before: 0, after: 0, hours: 0, lines: 0 });

  if (!validYear) return <p role="status" className="text-sm text-slate-600">Saisissez une année comprise entre 2020 et 2100.</p>;
  if (loadState === "loading") return <p role="status" className="rounded-2xl border border-slate-200/80 bg-white p-5 text-sm font-semibold text-slate-500">Chargement des données financières…</p>;
  if (loadState === "error") return <Card><CardContent className="space-y-3 p-5">
    <p role="alert">Impossible de charger le pilotage financier.</p>
    <Button variant="outline" onClick={() => void load()}>Réessayer</Button>
  </CardContent></Card>;

  return (
    <section className="space-y-5">
      {tab !== "commissions" && <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-slate-400">{scope}</h2>
        {month && visible[0] && <span className="rounded-full bg-[#E8EDF2] px-3 py-1 text-[11.5px] font-extrabold text-slate-700">{periodStatus(visible[0])}</span>}
      </div>}
      {tab === "summary" && <>
        {showErp && <SectionPanel icon={<Building2 />} title="Global ERP agence" subtitle="Tous les établissements, y compris les lignes sans liaison CRM ou sans commercial.">
          {erp.length ? <FinanceMetrics items={[
            ["CA HT", currency(erpTotal.revenue)], ["Marge avant CET", currency(erpTotal.before)],
            ["Marge après CET", currency(erpTotal.after)], ["Heures facturées", hours(erpTotal.hours)],
            ["Lignes ERP", String(erpTotal.lines)],
          ]} /> : <p className="text-sm text-slate-500">Aucun total ERP agence reçu sur cette période.</p>}
        </SectionPanel>}
        <SectionPanel icon={<Target />} title="Chiffre d’affaires et objectifs" subtitle="Objectif, planning et réalisé confirmé sur la période choisie.">
          <FinanceMetrics items={[
            ["Objectif de CA", sum("objectiveRows") ? currency(target) : perimetre.type === "agence" ? "Budget non saisi" : "—"],
            ["CA planning", plan(sum("planningEstimateCa"), sum("planningRows"))],
            ["Réalisé confirmé", money(actual, confirmed)],
            ["Progression", progress === null ? "—" : `${progress} %`],
            ["Écart à l’objectif", progress === null ? "—" : currency(actual - target)],
            ["Marge réelle avant CET", money(beforeCet, confirmed)],
            ["Taux de marge", actual > 0 ? percent(beforeCet / actual) : "—"],
            ["Écart à N−1", confirmed && sum("previousRows") ? currency(actual - previous) : "—"],
          ]} />
          {!month && chartData.some((row) => row.objectif !== null || row.planning !== null || row.reel !== null) && <>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
              <div>
                <h3 className="text-[13.5px] font-black text-slate-800">Comparatif du chiffre d’affaires</h3>
                <p className="text-[12px] font-medium text-slate-400">{chartMode === "total" ? "Cumul depuis janvier : chaque mois additionne les mois précédents." : "Montant de chaque mois."}</p>
              </div>
              <div className="inline-flex gap-1 rounded-[11px] bg-[#E8EDF2] p-1" role="group" aria-label="Mode du graphique">
                {([["month", "Par mois"], ["total", "Cumul annuel"]] as const).map(([value, label]) => (
                  <button key={value} type="button" aria-pressed={chartMode === value} onClick={() => setChartMode(value)}
                    className={`rounded-lg px-3.5 py-1.5 text-[12.5px] font-extrabold transition ${chartMode === value ? "bg-[#840404] text-white shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>{label}</button>
                ))}
              </div>
            </div>
            <div className="h-72 min-w-0" aria-label="Comparatif du chiffre d’affaires">
              <ResponsiveContainer width="100%" height="100%">{chartMode === "total" ? <LineChart data={chartData}>
                <CartesianGrid stroke="#EEF2F6" vertical={false} /><XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fill: "#94A3B8", fontSize: 12, fontWeight: 600 }} /><YAxis tickFormatter={axisCurrency} axisLine={false} tickLine={false} tick={{ fill: "#94A3B8", fontSize: 12 }} width={56} />
                <Tooltip formatter={(value) => currency(Number(value))} contentStyle={TOOLTIP_STYLE} cursor={{ fill: "rgba(148,163,184,0.12)" }} /><Legend iconType="circle" wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
                <Line dataKey="objectif" name="Objectif" stroke={SERIES.objective} strokeWidth={2.5} strokeDasharray="5 4" dot={false} connectNulls />
                <Line dataKey="planning" name="Planning" stroke={SERIES.planning} strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
                <Line dataKey="reel" name="Réalisé confirmé" stroke={SERIES.actual} strokeWidth={3} dot={{ r: 3.5 }} connectNulls />
              </LineChart> : <BarChart data={chartData}>
                <CartesianGrid stroke="#EEF2F6" vertical={false} /><XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fill: "#94A3B8", fontSize: 12, fontWeight: 600 }} /><YAxis tickFormatter={axisCurrency} axisLine={false} tickLine={false} tick={{ fill: "#94A3B8", fontSize: 12 }} width={56} />
                <Tooltip formatter={(value) => currency(Number(value))} contentStyle={TOOLTIP_STYLE} cursor={{ fill: "rgba(148,163,184,0.12)" }} /><Legend iconType="circle" wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
                <Bar dataKey="objectif" name="Objectif" fill={SERIES.objective} radius={[6, 6, 0, 0]} maxBarSize={22} />
                <Bar dataKey="planning" name="Planning" fill={SERIES.planning} radius={[6, 6, 0, 0]} maxBarSize={22} />
                <Bar dataKey="reel" name="Réalisé confirmé" fill={SERIES.actual} radius={[6, 6, 0, 0]} maxBarSize={22} />
              </BarChart>}</ResponsiveContainer>
            </div>
          </>}
        </SectionPanel>
      </>}
      {showErp && (tab === "summary" || tab === "actual" || tab === "forecast") && <FinanceTable
        title="Répartition par portefeuille"
        headings={["Portefeuille", "CA planning", "CA HT confirmé", "Marge avant CET", "Marge après CET"]}
        rows={[
          ["Portefeuille Agence", plan(agencySum("planning"), agencySum("planningRows")),
            money(agencySum("revenue"), agencySum("actualRows")), money(agencySum("before"), agencySum("actualRows")),
            money(agencySum("after"), agencySum("afterRows") > 0 && agencySum("afterRows") === agencySum("actualRows"))],
          ["Portefeuilles commerciaux", plan(sum("planningEstimateCa") - agencySum("planning"), sum("planningRows") - agencySum("planningRows")),
            money(actual - agencySum("revenue"), confirmed - agencySum("actualRows")), money(beforeCet - agencySum("before"), confirmed - agencySum("actualRows")),
            money(sum("marginAfterCet") - agencySum("after"), afterCetComplete)],
          ["Total agence", plan(sum("planningEstimateCa"), sum("planningRows")), money(actual, confirmed), money(beforeCet, confirmed), money(sum("marginAfterCet"), afterCetComplete)],
        ]}
        description="Le portefeuille Agence regroupe les établissements rattachés directement à l’Agence ; les autres sont suivis par un commercial." />}
      {tab === "forecast" && <FinanceTable title="Objectifs et prévisionnel" headings={["Période", "Objectif CA", "Objectif marge", "CA prévisionnel", "Marge prévisionnelle", "CA planning"]}
        rows={visible.map((row) => [MONTHS[row.month - 1], money(row.objectiveCa, row.objectiveRows), money(row.objectiveMargin, row.objectiveRows),
          money(row.forecastCa, row.forecastRows), money(row.forecastMargin, row.forecastRows), plan(row.planningEstimateCa, row.planningRows)])}
        description="Le prévisionnel commercial est saisi dans le CRM. Le planning agence transmet une estimation de CA HT." />}
      {tab === "actual" && <>
        <FinanceMetrics items={[
          ["CA HT confirmé", money(actual, confirmed)], ["Marge avant CET", money(beforeCet, confirmed)],
          ["Marge après CET", money(sum("marginAfterCet"), afterCetComplete)], ["Taux avant CET", actual > 0 ? `${(beforeCet / actual * 100).toFixed(1)} %` : "—"],
          ["Heures facturées", sum("hoursRows") ? hours(sum("hoursBilled")) : "—"],
        ]} />
        {(!month || !confirmed) && <FinanceTable title="Réels confirmés" headings={["Période", "Statut", "CA HT", "Marge avant CET", "Marge après CET", "Heures", "Clients"]}
          rows={visible.map((row) => [MONTHS[row.month - 1], periodStatus(row), money(row.actualCa, row.confirmedRows), money(row.marginBeforeCet, row.confirmedRows),
            money(row.marginAfterCet, row.afterCetRows > 0 && row.afterCetRows === row.confirmedRows),
            row.hoursRows ? hours(row.hoursBilled) : "—", row.confirmedRows ? String(row.clients.size) : "—"])} />}
        {sum("objectiveRows") > 0 && <p className="text-sm text-slate-600">Écart à l’objectif de marge selon la référence définie par la direction. <strong>{comparedMarginComplete ? currency(sum("actualMargin") - sum("objectiveMargin")) : "—"}</strong></p>}
      </>}
      {tab === "activity" && <ActivityOverview activity={activity} year={year} month={month} />}
      {tab === "commissions" && <>
        <SectionPanel icon={<Coins />} title={teamView ? "Primes des commerciaux" : isAdmin ? `Primes · ${selectedUserLabel}` : "Mes primes"}
          subtitle="Les primes confirmées sont figées sur la marge avant CET et rattachées à leur bénéficiaire.">
          <FinanceMetrics items={[["Primes confirmées", money(sum("prime"), sum("commissionRows"))],
            ...(showEstimate ? [["Estimation indicative", estimable.length ? currency(estimable.reduce((total, item) => total + (item.amount ?? 0), 0)) : "Non estimable"]] as [string, string][] : [])]} />
          {showEstimate && <p className="text-sm text-slate-500">Mois en cours. Le montant dépend du CA planning, de la dernière marge confirmée et du barème applicable.</p>}
        </SectionPanel>
        {showEstimate && estimated.length > 0 && <FinanceTable title="Estimation indicative par client"
          headings={["Client", "Dernier mois confirmé", "CA planning", "Estimation indicative"]}
          rows={estimated.map((item) => [item.clientName, item.lastConfirmedPeriod ?? "—", planningLabel(item.planningRevenue, currency),
            item.amount === null ? "Non estimable" : currency(item.amount)])} />}
        {sum("commissionRows") > 0 && <CommissionMonthTable
          rows={visible.filter((row) => row.commissionRows)}
          year={year}
          emphasize={currentMonthLabel}
          total={currency(visible.filter((row) => row.commissionRows).reduce((total, row) => total + row.prime, 0))}
          details={commissionDetails}
          detailsError={commissionDetailsError}
          openPeriod={openCommissionPeriod}
          onToggle={(period) => setOpenCommissionPeriod((current) => current === period ? null : period)}
          showCommercial={teamView}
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
  return <Card className="overflow-hidden">
    <div className="bg-[#1F2937] px-4 py-3 text-white">
      <h2 className="text-[14px] font-black tracking-[-0.01em]">Primes confirmées par mois</h2>
    </div>
    <CardContent className="p-0">
      <div className="overflow-x-auto">
        <table className="w-full min-w-max text-sm">
          <thead className={THEAD}>
            <tr>
              <th scope="col" className="px-4 py-2.5 text-left">Mois</th>
              <th scope="col" className="px-4 py-2.5 text-right">Montant</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => {
              const period = `${year}-${String(row.month).padStart(2, "0")}`;
              const label = MONTHS[row.month - 1];
              const open = openPeriod === period;
              const lines = (details ?? []).filter((line) => line.period_code === period);
              const primeTotal = lines.reduce((sum, line) => sum + Number(line.prime_montant), 0);
              const revenueTotal = lines.reduce((sum, line) => sum + Number(line.chiffre_affaires), 0);
              const marginTotal = lines.reduce((sum, line) => sum + Number(line.marge), 0);
              return <Fragment key={period}>
                <tr className={label === emphasize ? "bg-[#E4F1FA]/60" : "even:bg-[#F8FAFC] hover:bg-slate-50"}>
                  <th scope="row" className="px-4 py-2.5 text-left font-medium">
                    <button type="button" className="text-left font-bold text-slate-800 underline-offset-4 hover:underline" aria-expanded={open} onClick={() => onToggle(period)}>
                      {label}
                    </button>
                  </th>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-800">{currency(row.prime)}</td>
                </tr>
                {open && <tr>
                  <td colSpan={2} className="bg-slate-50 px-3 py-3">
                    {detailsError && <p role="alert" className="text-sm text-slate-700">Le détail des primes n’a pas pu être chargé.</p>}
                    {!detailsError && details === null && <p role="status" className="text-sm text-slate-600">Chargement du détail…</p>}
                    {!detailsError && details !== null && lines.length === 0 && <p className="text-sm text-slate-600">Aucune ligne de prime pour ce mois.</p>}
                    {!detailsError && details !== null && lines.length > 0 && <table className="w-full min-w-max text-sm">
                      <thead className="bg-white text-slate-700">
                        <tr>{detailHeadings.map((heading, index) => <th key={heading} scope="col" className={index < (showCommercial ? 2 : 1) ? "px-2 py-1.5 text-left" : "px-2 py-1.5 text-right"}>{heading}</th>)}</tr>
                      </thead>
                      <tbody className="divide-y">
                        {lines.map((line, index) => <tr key={`${line.etablissement_id}-${line.prime_beneficiaire_id ?? "none"}-${index}`} className="even:bg-white">
                          <td className="px-2 py-1.5 text-left">{line.nom || "Établissement"}</td>
                          {showCommercial && <td className="px-2 py-1.5 text-left">{commercialName(line.prime_beneficiaire_id)}</td>}
                          <td className="px-2 py-1.5 text-right tabular-nums">{currency(Number(line.chiffre_affaires))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{currency(Number(line.marge))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{line.prime_taux === null ? "—" : percent(Number(line.prime_taux))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums font-medium">{currency(Number(line.prime_montant))}</td>
                        </tr>)}
                      </tbody>
                      <tfoot>
                        <tr className="border-t font-semibold">
                          <td className="px-2 py-1.5 text-left">Total</td>
                          {showCommercial && <td />}
                          <td className="px-2 py-1.5 text-right tabular-nums">{currency(revenueTotal)}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{currency(marginTotal)}</td>
                          <td />
                          <td className="px-2 py-1.5 text-right tabular-nums">{currency(primeTotal)}</td>
                        </tr>
                      </tfoot>
                    </table>}
                  </td>
                </tr>}
              </Fragment>;
            })}
            <tr className="border-t-2 border-slate-200 bg-[#F5F7FA] font-black text-slate-800">
              <th scope="row" className="px-4 py-2.5 text-left">Total</th>
              <td className="px-4 py-2.5 text-right tabular-nums">{total}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </CardContent>
  </Card>;
}

const THEAD = "bg-[#F5F7FA] text-[10.5px] font-extrabold uppercase tracking-[0.08em] text-slate-500";
const TOOLTIP_STYLE = { borderRadius: 12, border: "1px solid #E5E7EB", boxShadow: "0 10px 24px -12px rgba(15,23,42,0.25)", fontSize: 12.5, fontWeight: 600 };

/** Indicateurs chiffrés : tuiles blanches, libellé discret, valeur forte (langage de l'App). */
function FinanceMetrics({ items }: { items: [string, string][] }) {
  const columns = items.length === 5 ? "xl:grid-cols-5" : "xl:grid-cols-4";
  return <dl className={`grid grid-cols-2 items-stretch gap-3 ${columns}`}>
    {items.map(([label, value]) => <div key={label} className="relative flex h-full min-h-[6rem] min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <dt className="line-clamp-2 min-h-8 text-[10.5px] font-extrabold uppercase leading-4 tracking-[0.08em] text-slate-400">{label}</dt>
      <dd className={`mt-auto pt-2 text-[21px] font-black leading-6 tracking-[-0.02em] tabular-nums ${value === "—" ? "text-slate-300" : "text-slate-800"}`}>{value}</dd>
    </div>)}
  </dl>;
}

function FinanceTable({ title, headings, rows, description }: { title: string; headings: string[]; rows: string[][]; description?: string }) {
  return <Card className="overflow-hidden">
    <div className="bg-[#1F2937] px-4 py-3 text-white">
      <h2 className="text-[14px] font-black tracking-[-0.01em]">{title}</h2>
      {description && <p className="mt-0.5 text-[12px] font-medium text-white/60">{description}</p>}
    </div>
    <CardContent className="p-0">
    <div className="overflow-x-auto">
      <table className="w-full min-w-max text-sm">
        <thead className={THEAD}><tr>{headings.map((label, index) => <th key={label} scope="col" className={index === 0 ? "px-4 py-2.5 text-left" : "px-4 py-2.5 text-right"}>{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{rows.map(([label, ...cells], index) => <tr key={`${label}-${index}`} className="transition-colors even:bg-[#F8FAFC] hover:bg-slate-50">
          <th scope="row" className="px-4 py-2.5 text-left font-bold text-slate-800">{label}</th>
          {cells.map((value, index) => <td className={`px-4 py-2.5 text-right tabular-nums ${value === "—" ? "text-slate-300" : "font-medium text-slate-700"}`} key={headings[index + 1]}>{value}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </CardContent></Card>;
}

function ActivityOverview({ activity, year, month }: { activity: ActivityItem[]; year: number; month: string }) {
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
    {!month && monthly.some((period) => period.done || period.target !== null) && <SectionPanel icon={<Target />} title="Actions par mois" subtitle="Actions réalisées face aux objectifs.">
      <div className="h-60 min-w-0"><ResponsiveContainer width="100%" height="100%"><BarChart data={monthly}>
        <CartesianGrid stroke="#EEF2F6" vertical={false} /><XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fill: "#94A3B8", fontSize: 12, fontWeight: 600 }} /><YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: "#94A3B8", fontSize: 12 }} width={36} />
        <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: "rgba(148,163,184,0.12)" }} /><Legend iconType="circle" wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
        <Bar dataKey="target" name="Objectifs" fill={SERIES.objective} radius={[6, 6, 0, 0]} maxBarSize={22} /><Bar dataKey="done" name="Actions réalisées" fill={SERIES.actual} radius={[6, 6, 0, 0]} maxBarSize={22} />
      </BarChart></ResponsiveContainer></div>
    </SectionPanel>}
    <FinanceTable title="Actions réalisées et objectifs" headings={["Période", ...kinds.map((kind) => ACTIONS[kind])]}
      description="Chaque cellule indique les actions réalisées et l’objectif quand il est renseigné."
      rows={periods.map((period) => [period.label, ...items(period.month).map((value) => value?.target != null ? `${value.done} / ${value.target}` : `${value?.done ?? 0} / —`)])} />
  </section>;
}
