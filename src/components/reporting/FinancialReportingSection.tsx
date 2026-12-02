import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useUserView } from "@/contexts/UserViewContext";
import { portfolioCommercialId } from "@/lib/portfolio";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type FinancialTab = "summary" | "forecast" | "actual" | "commissions";

interface MonthSummary { objectiveRows: number; forecastRows: number; planningRows: number; hoursRows: number; comparisonRows: number; commissionRows: number; previousRows: number; month: number; objectiveCa: number; objectiveMargin: number; forecastCa: number; forecastMargin: number; planningEstimateCa: number; planningEstimateMargin: number; actualCa: number; actualMargin: number; marginBeforeCet: number; marginAfterCet: number; afterCetRows: number; hoursBilled: number; previousYearCa: number; prime: number; clients: Set<string>; marginReferences: Set<string>; confirmed: boolean; actualRows: number; confirmedRows: number }
interface ErpMonth { periodCode: string; revenue: number; marginBeforeCet: number; marginAfterCet: number; hoursBilled: number; erpRows: number }
interface FinanceDetails { commissions: { period_code: string; commission: number }[]; erpMonths: ErpMonth[] }
const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const currency = (value: number) => value.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const emptyRows = (): MonthSummary[] => MONTHS.map((_, index) => ({ objectiveRows: 0, forecastRows: 0, planningRows: 0, hoursRows: 0, comparisonRows: 0, commissionRows: 0, previousRows: 0, month: index + 1, objectiveCa: 0, objectiveMargin: 0, forecastCa: 0, forecastMargin: 0, planningEstimateCa: 0, planningEstimateMargin: 0, actualCa: 0, actualMargin: 0, marginBeforeCet: 0, marginAfterCet: 0, afterCetRows: 0, hoursBilled: 0, previousYearCa: 0, prime: 0, clients: new Set<string>(), marginReferences: new Set<string>(), confirmed: false, actualRows: 0, confirmedRows: 0 }));

export function FinancialReportingSection({ year, month, tab, revision }: { year: number; month: string; tab: FinancialTab; revision: number }) {
  const { currentRole, currentUserId, selectedUserId, selectedUserLabel } = useUserView();
  const [rows, setRows] = useState<MonthSummary[]>(emptyRows);
  const [erpMonths, setErpMonths] = useState<ErpMonth[]>([]);
  const [syncSummary, setSyncSummary] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [refresh, setRefresh] = useState(0);
  const sequence = useRef(0);
  const [syncing, setSyncing] = useState(false);
  const isAdmin = currentRole === "admin";
  const activeUserId = isAdmin ? portfolioCommercialId(selectedUserId) : currentUserId;
  const showErp = isAdmin && selectedUserId === "tous";
  const validYear = Number.isInteger(year) && year >= 2020 && year <= 2100;

  const load = useCallback(async () => {
    const request = ++sequence.current;
    setLoadState("loading");
    setRows(emptyRows());
    setErpMonths([]);
    if ((!activeUserId && !showErp) || !validYear) return;
    const start = `${year}-01`;
    const end = `${year}-12`;
    const previousStart = `${year - 1}-01`;
    const previousEnd = `${year - 1}-12`;
    let targets = supabase.from("objectifs_financiers").select("user_id, period_code, objectif_ca, objectif_marge, reference_marge").gte("period_code", start).lte("period_code", end);
    let forecasts = supabase.from("previsions_clients").select("period_code, chiffre_affaires_previsionnel, marge_previsionnelle, chiffre_affaires_estime_planning, marge_estimee_planning, planning_synced_at").gte("period_code", start).lte("period_code", end);
    let actuals = supabase.from("performances_clients").select("user_id, period_code, etablissement_id, chiffre_affaires, marge, marge_apres_cet, heures_facturees, statut_cloture").gte("period_code", start).lte("period_code", end);
    const finance = supabase.rpc("crm_reporting_finance_v1", { p_year: year, p_user_id: activeUserId });
    let previousActuals = supabase.from("performances_clients").select("period_code, chiffre_affaires, statut_cloture").gte("period_code", previousStart).lte("period_code", previousEnd);
    if (activeUserId) { targets = targets.eq("user_id", activeUserId); forecasts = forecasts.eq("user_id", activeUserId); actuals = actuals.eq("user_id", activeUserId); previousActuals = previousActuals.eq("user_id", activeUserId); }
    const [targetResult, forecastResult, actualResult, financeResult, previousActualResult] = await Promise.all([targets, forecasts, actuals, finance, previousActuals]);
    if (request !== sequence.current) return;
    if ([targetResult, forecastResult, actualResult, financeResult, previousActualResult].some((result) => result.error)) {
      setLoadState("error");
      return;
    }
    const financeDetails = financeResult.data as unknown as FinanceDetails;
    setErpMonths(financeDetails.erpMonths);
    const next = emptyRows();
    const marginReferenceByUserPeriod = new Map<string, string>();
    for (const item of targetResult.data ?? []) { const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { const reference = item.reference_marge ?? "avant_cet"; row.objectiveRows++; row.objectiveCa += Number(item.objectif_ca); row.objectiveMargin += Number(item.objectif_marge); row.marginReferences.add(reference); marginReferenceByUserPeriod.set(`${item.user_id}|${item.period_code}`, reference); } }
    for (const item of forecastResult.data ?? []) { const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { row.forecastRows++; row.forecastCa += Number(item.chiffre_affaires_previsionnel); row.forecastMargin += Number(item.marge_previsionnelle); if (item.planning_synced_at || Number(item.chiffre_affaires_estime_planning) !== 0) row.planningRows++; row.planningEstimateCa += Number(item.chiffre_affaires_estime_planning); row.planningEstimateMargin += Number(item.marge_estimee_planning); } }
    for (const item of actualResult.data ?? []) {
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
    for (const item of previousActualResult.data ?? []) { if (item.statut_cloture !== "confirme") continue; const row = next[Number(item.period_code.slice(5, 7)) - 1]; if (row) { row.previousRows++; row.previousYearCa += Number(item.chiffre_affaires); } }
    for (const row of next) row.confirmed = row.actualRows > 0 && row.actualRows === row.confirmedRows;
    setRows(next);
    setLoadState("ready");
  }, [activeUserId, showErp, validYear, year]);

  useEffect(() => { void load(); }, [load, refresh, revision]);

  const syncAgencyActuals = async () => {
    setSyncing(true);
    setSyncSummary(null);
    const { data, error } = await supabase.functions.invoke("sync-agency-actuals", {
      body: { fromPeriod: `${year}-${month || "01"}`, toPeriod: `${year}-${month || "12"}` },
    });
    setSyncing(false);
    if (error || data?.error) {
      toast.error(data?.error ?? error?.message ?? "La synchronisation avec l’app agence a échoué.");
      return;
    }
    const scope = data.erpCoverage;
    const coverage = scope
      ? `${scope.erpRows} lignes ERP, dont ${scope.withoutLink} sans lien CRM, ${scope.unrecognizedErp} non rattachées côté agence et ${scope.notTransmitted} reliées non transmises.`
      : "Couverture ERP globale indisponible : les lignes sans lien ne sont pas dénombrées.";
    setSyncSummary(`${data.receivedActuals ?? 0} lignes reçues : ${data.insertedActuals ?? 0} créées, ${data.updatedActuals ?? 0} mises à jour, ${data.unchangedActuals ?? 0} inchangées, ${data.skippedWithoutCommercial ?? 0} sans commercial, ${data.skippedManual ?? 0} saisies manuelles préservées. ${coverage}`);
    // Le filtre peut avoir changé pendant la synchronisation.
    setRefresh((value) => value + 1);
  };

  const visible = month ? rows.filter((row) => row.month === Number(month)) : rows;
  const erp = month ? erpMonths.filter((item) => item.periodCode === `${year}-${month}`) : erpMonths;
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
  const erpTotal = erp.reduce((total, m) => ({
    revenue: total.revenue + m.revenue, before: total.before + m.marginBeforeCet,
    after: total.after + m.marginAfterCet, hours: total.hours + m.hoursBilled,
    lines: total.lines + m.erpRows,
  }), { revenue: 0, before: 0, after: 0, hours: 0, lines: 0 });

  if (!validYear) return <p role="status" className="text-sm text-slate-600">Saisissez une année comprise entre 2020 et 2100.</p>;
  if (loadState === "loading") return <p role="status" className="rounded-xl border bg-white p-4 text-sm text-slate-600">Chargement des données financières…</p>;
  if (loadState === "error") return <Card><CardContent className="space-y-3 p-5">
    <p role="alert">Impossible de charger le pilotage financier.</p>
    <Button variant="outline" onClick={() => void load()}>Réessayer</Button>
  </CardContent></Card>;

  return (
    <section className="space-y-5">
      {tab !== "commissions" && <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900">{scope}</h2>
        {isAdmin && (tab === "summary" || tab === "actual") && <Button variant="outline" onClick={() => void syncAgencyActuals()} disabled={syncing}>
          <RefreshCw className="mr-2 h-4 w-4" />{syncing ? "Synchronisation…" : "Synchroniser les réels agence"}
        </Button>}
      </div>}
      {syncSummary && (tab === "summary" || tab === "actual") && <p role="status" className="rounded-xl border bg-white p-3 text-sm">{syncSummary}</p>}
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
            ["Objectif direction", money(target, sum("objectiveRows"))],
            ["Réalisé confirmé", money(actual, confirmed)],
            ["Progression", progress === null ? "—" : `${progress} %`],
            ["Écart à l’objectif", progress === null ? "—" : currency(actual - target)],
            ["Écart à N−1", confirmed && sum("previousRows") ? currency(actual - previous) : "—"],
          ]} />
          {!month && visible.some((row) => row.objectiveRows || row.confirmedRows || row.previousRows) && <div className="h-64 w-full" aria-label="Comparatif mensuel du chiffre d’affaires">
            <ResponsiveContainer width="100%" height="100%"><BarChart data={visible.map((row) => ({
              month: MONTHS[row.month - 1].slice(0, 3), objectif: row.objectiveRows ? row.objectiveCa : null,
              reel: row.confirmedRows ? row.actualCa : null, precedent: row.previousRows ? row.previousYearCa : null,
            }))}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="month" /><YAxis tickFormatter={(value) => `${Math.round(Number(value) / 1000)} k€`} /><Tooltip formatter={(value) => currency(Number(value))} /><Legend /><Bar dataKey="objectif" name="Objectif" fill="#840404" /><Bar dataKey="reel" name="Réalisé validé" fill="#047857" /><Bar dataKey="precedent" name="CA N−1" fill="#64748b" /></BarChart></ResponsiveContainer>
          </div>}
        </CardContent></Card>
      </>}
      {tab === "forecast" && <FinanceTable title="Objectifs et prévisionnel" headings={["Période", "Objectif CA", "Objectif marge", "CA prévisionnel", "Marge prévisionnelle", "CA planning agence"]}
        rows={visible.map((row) => [MONTHS[row.month - 1], money(row.objectiveCa, row.objectiveRows), money(row.objectiveMargin, row.objectiveRows),
          money(row.forecastCa, row.forecastRows), money(row.forecastMargin, row.forecastRows), money(row.planningEstimateCa, row.planningRows)])}
        description="Le prévisionnel commercial est saisi dans le CRM. Le planning agence transmet une estimation de CA HT." />}
      {tab === "actual" && <>
        <FinanceMetrics items={[
          ["CA HT confirmé", money(actual, confirmed)], ["Marge avant CET", money(beforeCet, confirmed)],
          ["Marge après CET", money(sum("marginAfterCet"), afterCetComplete)], ["Taux avant CET", actual > 0 ? `${(beforeCet / actual * 100).toFixed(1)} %` : "—"],
          ["Heures facturées", sum("hoursRows") ? hours(sum("hoursBilled")) : "—"],
        ]} />
        {(!month || !confirmed) && <FinanceTable title="Réels confirmés" headings={["Période", "CA HT", "Marge avant CET", "Marge après CET", "Heures", "Clients"]}
          rows={visible.map((row) => [MONTHS[row.month - 1], money(row.actualCa, row.confirmedRows), money(row.marginBeforeCet, row.confirmedRows),
            money(row.marginAfterCet, row.afterCetRows > 0 && row.afterCetRows === row.confirmedRows),
            row.hoursRows ? hours(row.hoursBilled) : "—", row.confirmedRows ? String(row.clients.size) : "—"])} />}
        {sum("objectiveRows") > 0 && <p className="text-sm text-slate-600">Écart à l’objectif de marge selon la référence définie par la direction. <strong>{comparedMarginComplete ? currency(sum("actualMargin") - sum("objectiveMargin")) : "—"}</strong></p>}
      </>}
      {tab === "commissions" && <>
        <Card><CardContent className="space-y-4 p-5">
          <div>
            <h2 className="text-lg font-semibold">{showErp ? "Primes des commerciaux" : isAdmin ? `Primes · ${selectedUserLabel}` : "Mes primes"}</h2>
            <p className="mt-1 text-sm text-slate-600">Les primes confirmées sont figées sur la marge avant CET et rattachées à leur bénéficiaire.</p>
          </div>
          <FinanceMetrics items={[["Confirmé", money(sum("prime"), sum("commissionRows"))], ["Estimation", "Non disponible"]]} />
        </CardContent></Card>
        {!month && sum("commissionRows") > 0 && <FinanceTable title="Primes confirmées par mois" headings={["Période", "Montant"]}
          rows={visible.filter((row) => row.commissionRows).map((row) => [MONTHS[row.month - 1], currency(row.prime)])} />}
      </>}
    </section>
  );
}

type NumericField<T> = { [K in keyof T]: T[K] extends number ? K : never }[keyof T];
const money = (value: number, available: number | boolean) => available ? currency(value) : "—";
const hours = (value: number) => `${value.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} h`;

function FinanceMetrics({ items }: { items: [string, string][] }) {
  return <dl className="grid gap-x-5 gap-y-4 rounded-lg bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-5">
    {items.map(([label, value]) => <div key={label} className="min-w-0">
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-slate-950">{value}</dd>
    </div>)}
  </dl>;
}

function FinanceTable({ title, headings, rows, description }: { title: string; headings: string[]; rows: string[][]; description?: string }) {
  return <Card><CardContent className="p-5">
    <h2 className="text-lg font-semibold">{title}</h2>
    {description && <p className="mt-1 text-sm text-slate-600">{description}</p>}
    <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-max text-sm">
        <thead className="bg-slate-50 text-slate-700"><tr>{headings.map((label, index) => <th key={label} scope="col" className={index === 0 ? "px-3 py-2 text-left" : "px-3 py-2 text-right"}>{label}</th>)}</tr></thead>
        <tbody className="divide-y">{rows.map(([label, ...cells]) => <tr key={label}>
          <th scope="row" className="px-3 py-2 text-left font-medium">{label}</th>
          {cells.map((value, index) => <td className="px-3 py-2 text-right tabular-nums" key={headings[index + 1]}>{value}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </CardContent></Card>;
}
