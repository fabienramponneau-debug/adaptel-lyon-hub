import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Building2, CheckCircle2, History, Plus, Save, Trash2, Unlink } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useUserView } from "@/contexts/UserViewContext";
import { portfolioCommercialId } from "@/lib/portfolio";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FrenchDecimalInput } from "@/components/ui/french-decimal-input";
import { Label } from "@/components/ui/label";

type EstablishmentStatus = "prospect" | "client" | "ancien_client";
interface EstablishmentOption { id: string; nom: string; statut: EstablishmentStatus; agency_client_id: string | null; client_triggered_at: string | null }
interface ClientRow {
  id: string;
  nom: string;
  statut: EstablishmentStatus;
  agencyClientId: string | null;
  triggeredAt: string | null;
  forecastRecordId: string | null;
  actualRecordId: string | null;
  forecastCa: number;
  forecastMargin: number;
  forecastRate: number;
  planningEstimateCa: number | null;
  planningEstimateMargin: number | null;
  actualCa: number;
  actualMargin: number;
  actualMarginAfterCet: number | null;
  hoursBilled: number | null;
  actualSource: "manuel" | "agence" | null;
  confirmed: boolean;
}
interface HistoryRow {
  id: string;
  record_type: string;
  operation: string;
  changed_at: string;
  change_source: string;
  changer: { prenom: string | null; nom: string | null } | { prenom: string | null; nom: string | null }[] | null;
}

const db = supabase as unknown as SupabaseClient;
const currency = (value: number | null) => value === null ? "—" : value.toLocaleString("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 2 });
const marginRate = (margin: number | null, revenue: number) => margin !== null && revenue > 0 ? (margin / revenue) * 100 : 0;
const recordLabel: Record<string, string> = { objectif_financier: "Objectif admin", prevision_client: "Prévision commerciale", performance_client: "Réalisé" };

export function ClientPerformanceManager({ periodCode, mode, onSaved }: { periodCode: string; mode: "forecast" | "actual"; onSaved: () => void }) {
  const isForecast = mode === "forecast";
  const { currentRole, currentUserId, selectedUserId, users } = useUserView();
  const [allRows, setRows] = useState<ClientRow[]>([]);
  const [prospects, setProspects] = useState<EstablishmentOption[]>([]);
  const [selectedProspectId, setSelectedProspectId] = useState("");
  const [prospectSearch, setProspectSearch] = useState("");
  const [clientSearch, setClientSearch] = useState("");
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const [historyState, setHistoryState] = useState<"idle" | "loading" | "error">("idle");
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const loadSequence = useRef(0);
  const normalizedClientSearch = clientSearch.trim().toLocaleLowerCase("fr");
  const rows = useMemo(
    () => normalizedClientSearch ? allRows.filter((row) => row.nom.toLocaleLowerCase("fr").includes(normalizedClientSearch)) : allRows,
    [allRows, normalizedClientSearch]
  );
  const isAdmin = currentRole === "admin";
  const activeUserId = isAdmin ? portfolioCommercialId(selectedUserId) : currentUserId;
  const activeUserLabel = users.find((user) => user.id === activeUserId)?.label ?? "ce commercial";
  const canEditForecasts = isAdmin || activeUserId === currentUserId;

  useEffect(() => {
    setSelectedProspectId("");
    setClientSearch("");
    setProspectSearch("");
  }, [activeUserId]);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setRows([]);
    setLoadError(false);
    setProspects([]);
    if (!activeUserId) { setLoading(false); return; }
    setLoading(true);
    const [triggeredResult, forecastResult, actualResult, prospectResult] = await Promise.all([
      db.from("establishments").select("id, nom, statut, agency_client_id, client_triggered_at").eq("actif", true).eq("statut", "client").eq("commercial_id", activeUserId).order("nom"),
      isForecast ? db.from("previsions_clients").select("id, etablissement_id, chiffre_affaires_previsionnel, marge_previsionnelle, chiffre_affaires_estime_planning, marge_estimee_planning, planning_synced_at").eq("user_id", activeUserId).eq("period_code", periodCode) : { data: [], error: null },
      db.from("performances_clients").select("id, etablissement_id, chiffre_affaires, marge, marge_apres_cet, heures_facturees, source, statut_cloture").eq("user_id", activeUserId).eq("period_code", periodCode),
      isForecast ? db.from("establishments").select("id, nom, statut, agency_client_id, client_triggered_at").eq("actif", true).eq("statut", "prospect").eq("commercial_id", activeUserId).order("nom") : { data: [], error: null },
    ]);
    if (sequence !== loadSequence.current) return;
    if (triggeredResult.error || forecastResult.error || actualResult.error || prospectResult.error) {
      setLoadError(true);
      setLoading(false);
      return;
    }

    const triggered = (triggeredResult.data ?? []) as EstablishmentOption[];
    const forecasts = forecastResult.data ?? [];
    const actuals = actualResult.data ?? [];
    const portfolioProspects = (prospectResult.data ?? []) as EstablishmentOption[];
    const existingIds = new Set(triggered.map((client) => client.id));
    const prospectById = new Map(portfolioProspects.map((client) => [client.id, client]));
    const extraIds = [...new Set([...forecasts.map((item) => item.etablissement_id), ...actuals.map((item) => item.etablissement_id)])].filter((id) => !existingIds.has(id));
    const extras = extraIds.flatMap((id) => {
      const prospect = prospectById.get(id);
      return prospect ? [prospect] : [];
    });
    const missingIds = extraIds.filter((id) => !prospectById.has(id));
    if (missingIds.length > 0) {
      const extraResult = await db.from("establishments").select("id, nom, statut, agency_client_id, client_triggered_at").in("id", missingIds).order("nom");
      if (sequence !== loadSequence.current) return;
      if (extraResult.error) toast.error("Certains prospects prévisionnels n’ont pas pu être chargés.");
      else extras.push(...(extraResult.data ?? []) as EstablishmentOption[]);
    }

    const forecastByClient = new Map(forecasts.map((item) => [item.etablissement_id, item]));
    const actualByClient = new Map(actuals.map((item) => [item.etablissement_id, item]));
    const establishments = [...triggered, ...extras].sort((left, right) => left.nom.localeCompare(right.nom, "fr"));
    setRows(establishments.map((client) => {
      const forecast = forecastByClient.get(client.id);
      const actual = actualByClient.get(client.id);
      const forecastCa = Number(forecast?.chiffre_affaires_previsionnel ?? 0);
      const forecastMargin = Number(forecast?.marge_previsionnelle ?? 0);
      return {
        id: client.id,
        nom: client.nom,
        statut: client.statut,
        agencyClientId: client.agency_client_id,
        triggeredAt: client.client_triggered_at,
        forecastRecordId: forecast?.id ?? null,
        actualRecordId: actual?.id ?? null,
        forecastCa,
        forecastMargin,
        forecastRate: marginRate(forecastMargin, forecastCa),
        planningEstimateCa: forecast?.planning_synced_at || Number(forecast?.chiffre_affaires_estime_planning ?? 0) !== 0 ? Number(forecast?.chiffre_affaires_estime_planning ?? 0) : null,
        planningEstimateMargin: forecast?.marge_estimee_planning == null ? null : Number(forecast.marge_estimee_planning),
        actualCa: Number(actual?.chiffre_affaires ?? 0),
        actualMargin: Number(actual?.marge ?? 0),
        actualMarginAfterCet: actual?.marge_apres_cet == null ? null : Number(actual.marge_apres_cet),
        hoursBilled: actual?.heures_facturees == null ? null : Number(actual.heures_facturees),
        actualSource: actual?.source ?? null,
        confirmed: actual?.statut_cloture === "confirme",
      };
    }));
    const visibleIds = new Set(establishments.map((item) => item.id));
    setProspects(portfolioProspects.filter((item) => !visibleIds.has(item.id)));
    setLoading(false);
  }, [activeUserId, isForecast, periodCode]);

  useEffect(() => { void load(); }, [load]);

  const loadHistory = async () => {
    if (!activeUserId || historyState === "loading") return;
    setHistoryState("loading");
    const { data, error } = await db.from("financial_change_history")
      .select("id, record_type, operation, changed_at, change_source, changer:changed_by(prenom, nom)")
      .eq("user_id", activeUserId).eq("period_code", periodCode)
      .order("changed_at", { ascending: false }).limit(30);
    setHistoryState(error ? "error" : "idle");
    if (!error) setHistory(data as HistoryRow[]);
  };

  const missingAgencyLinks = allRows.filter((row) => row.statut === "client" && !row.agencyClientId).length;
  const monthConfirmed = allRows.some((row) => row.actualRecordId) && allRows.filter((row) => row.actualRecordId).every((row) => row.confirmed);
  const normalizedProspectSearch = prospectSearch.trim().toLocaleLowerCase("fr");
  const visibleProspects = normalizedProspectSearch ? prospects.filter((prospect) => prospect.nom.toLocaleLowerCase("fr").includes(normalizedProspectSearch)) : prospects;

  const updateForecastCa = (id: string, value: number) => setRows((current) => current.map((row) => row.id === id ? { ...row, forecastCa: Math.max(0, value), forecastMargin: Math.max(0, value) * row.forecastRate / 100 } : row));
  const updateForecastRate = (id: string, value: number) => setRows((current) => current.map((row) => row.id === id ? { ...row, forecastRate: Math.max(0, value), forecastMargin: row.forecastCa * Math.max(0, value) / 100 } : row));
  const updateActualCa = (id: string, value: number) => setRows((current) => current.map((row) => row.id === id ? { ...row, actualCa: Math.max(0, value) } : row));
  const updateActualMargin = (id: string, value: number) => setRows((current) => current.map((row) => row.id === id ? { ...row, actualMargin: value } : row));

  const addProspect = () => {
    const prospect = prospects.find((item) => item.id === selectedProspectId);
    if (!prospect) return;
    const newRow: ClientRow = { id: prospect.id, nom: prospect.nom, statut: "prospect", agencyClientId: prospect.agency_client_id, triggeredAt: null, forecastRecordId: null, actualRecordId: null, forecastCa: 0, forecastMargin: 0, forecastRate: 0, planningEstimateCa: null, planningEstimateMargin: null, actualCa: 0, actualMargin: 0, actualMarginAfterCet: null, hoursBilled: null, actualSource: null, confirmed: false };
    setRows((current) => [...current, newRow].sort((left, right) => left.nom.localeCompare(right.nom, "fr")));
    setProspects((current) => current.filter((item) => item.id !== prospect.id));
    setSelectedProspectId("");
  };

  const removeProspect = async (row: ClientRow) => {
    if (row.forecastRecordId) {
      const { error } = await db.from("previsions_clients").delete().eq("id", row.forecastRecordId);
      if (error) { toast.error(error.message); return; }
    }
    setRows((current) => current.filter((item) => item.id !== row.id));
    const restoredProspect: EstablishmentOption = { id: row.id, nom: row.nom, statut: "prospect", agency_client_id: row.agencyClientId, client_triggered_at: null };
    setProspects((current) => [...current, restoredProspect].sort((left, right) => left.nom.localeCompare(right.nom, "fr")));
    toast.success("Prospect retiré du prévisionnel.");
    await load();
    onSaved();
  };

  const saveMonth = async (confirm = false) => {
    if (!activeUserId) return;
    setSaving(true);
    const operations: PromiseLike<{ error: { message: string } | null }>[] = [];
    if (isForecast && canEditForecasts) {
      const forecastRows = allRows.filter((row) => row.forecastRecordId || row.forecastCa !== 0 || row.forecastMargin !== 0 || row.statut === "prospect");
      if (forecastRows.length > 0) operations.push(db.from("previsions_clients").upsert(forecastRows.map((row) => ({ user_id: activeUserId, etablissement_id: row.id, period_code: periodCode, chiffre_affaires_previsionnel: row.forecastCa, marge_previsionnelle: row.forecastMargin })), { onConflict: "user_id,etablissement_id,period_code" }));
    }
    if (!isForecast && isAdmin) {
      const actualRows = allRows.filter((row) => row.actualSource !== "agence" && (!row.agencyClientId || row.actualSource === "manuel") && (row.actualRecordId || row.actualCa !== 0 || row.actualMargin !== 0));
      if (actualRows.length > 0) operations.push(db.from("performances_clients").upsert(actualRows.map((row) => ({ user_id: activeUserId, etablissement_id: row.id, period_code: periodCode, chiffre_affaires: row.actualCa, marge: row.actualMargin, agency_client_id: row.agencyClientId, source: "manuel", statut_cloture: confirm ? "confirme" : (row.confirmed ? "confirme" : "brouillon"), cloture_at: confirm ? new Date().toISOString() : null, cloture_by: confirm ? currentUserId : null })), { onConflict: "user_id,etablissement_id,period_code" }));
    }
    const results = await Promise.all(operations);
    setSaving(false);
    const error = results.find((result) => result.error)?.error;
    if (error) toast.error(error.message);
    else {
      toast.success(confirm ? "Résultats validés et mois clôturé." : "Données du mois enregistrées.");
      await load();
      if (history) void loadHistory();
      onSaved();
    }
  };

  if (!activeUserId) return <Card><CardContent className="p-6 text-sm text-muted-foreground">
    {isAdmin ? "Sélectionnez un commercial dans le filtre Vue pour son suivi mensuel. Le total agence est dans le pilotage financier." : "Aucun commercial actif disponible."}
  </CardContent></Card>;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg"><Building2 className="h-5 w-5" />{isForecast ? "Prévisions par client" : "Réalisé par client"}</CardTitle>
      </CardHeader>
      {loadError ? <CardContent className="space-y-3">
        <p role="alert" className="text-sm">Impossible de charger les données mensuelles.</p>
        <Button variant="outline" onClick={() => void load()}>Réessayer</Button>
      </CardContent> : <CardContent className="space-y-5">
        {loading && <p role="status" className="text-sm text-slate-600">Chargement du mois…</p>}
        {isForecast && canEditForecasts && prospects.length > 0 && <div className="grid gap-3 rounded-xl border bg-white p-4 lg:grid-cols-[minmax(180px,0.65fr)_minmax(260px,1fr)_auto] lg:items-end"><div className="space-y-2"><Label htmlFor="forecast-prospect-search">Rechercher un prospect</Label><Input id="forecast-prospect-search" type="search" placeholder="Nom de l’établissement…" value={prospectSearch} onChange={(event) => setProspectSearch(event.target.value)} /></div><div className="space-y-2"><Label htmlFor="forecast-prospect">Ajouter au prévisionnel de {periodCode.slice(5, 7)}/{periodCode.slice(0, 4)}</Label><select id="forecast-prospect" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={selectedProspectId} onChange={(event) => setSelectedProspectId(event.target.value)}><option value="">Choisir parmi {visibleProspects.length} prospect{visibleProspects.length > 1 ? "s" : ""} de {activeUserLabel}</option>{visibleProspects.map((prospect) => <option key={prospect.id} value={prospect.id}>{prospect.nom}</option>)}</select></div><Button variant="outline" onClick={addProspect} disabled={!selectedProspectId}><Plus className="mr-2 h-4 w-4" />Ajouter</Button></div>}
        {!isForecast && missingAgencyLinks > 0 && <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"><Unlink className="mt-0.5 h-4 w-4 shrink-0" /><span>{missingAgencyLinks} client{missingAgencyLinks > 1 ? "s" : ""} attribué{missingAgencyLinks > 1 ? "s" : ""} à rapprocher avec l’app agence.</span></div>}

        <div className="max-w-sm space-y-1.5">
          <Label htmlFor="client-finance-search">Client ou prospect</Label>
          <Input id="client-finance-search" type="search" placeholder="Nom de l’établissement…" value={clientSearch} onChange={(event) => setClientSearch(event.target.value)} />
        </div>
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-slate-50 text-left text-slate-700"><tr>
              <th scope="col" className="px-3 py-3">Établissement</th>
              {isForecast ? <>
                <th scope="col" className="px-3 py-3">CA prévisionnel</th><th scope="col" className="px-3 py-3">Taux prévu</th>
                <th scope="col" className="px-3 py-3 text-right">Marge prévue</th><th scope="col" className="px-3 py-3 text-right">CA planning</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </> : <>
                <th scope="col" className="px-3 py-3">CA réel</th><th scope="col" className="px-3 py-3">Marge avant CET</th>
                <th scope="col" className="px-3 py-3 text-right">Marge après CET</th><th scope="col" className="px-3 py-3 text-right">Heures</th>
                <th scope="col" className="px-3 py-3">Statut</th>
              </>}
            </tr></thead>
            <tbody className="divide-y">
              {rows.map((row) => {
                const actualReadOnly = row.actualSource === "agence" || (!!row.agencyClientId && row.actualSource !== "manuel") || row.confirmed;
                const actualEditable = isAdmin && !actualReadOnly;
                return <tr key={row.id} className="hover:bg-slate-50">
                  <th scope="row" className="px-3 py-3 font-medium">
                    {row.nom}
                    {row.actualSource === "agence" && !isForecast && <span className="block text-xs font-normal text-slate-600">Import agence</span>}
                  </th>
                  {isForecast ? <>
                    <td className="px-3 py-2"><FrenchDecimalInput aria-label={`Prévision CA ${row.nom}`} min={0} decimals={2} value={row.forecastCa} onValueChange={(value) => updateForecastCa(row.id, value)} disabled={!canEditForecasts || row.confirmed} className="h-9 w-28" /></td>
                    <td className="px-3 py-2"><FrenchDecimalInput aria-label={`Taux de marge prévu ${row.nom}`} min={0} decimals={2} value={row.forecastRate} onValueChange={(value) => updateForecastRate(row.id, value)} disabled={!canEditForecasts || row.confirmed} className="h-9 w-24" /></td>
                    <td className="px-3 py-2 text-right tabular-nums">{currency(row.forecastMargin)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{currency(row.planningEstimateCa)}</td>
                    <td className="px-3 py-2">{row.statut === "prospect" && canEditForecasts && row.planningEstimateCa === null &&
                      <Button variant="ghost" size="icon" aria-label={`Retirer ${row.nom} du prévisionnel`} onClick={() => void removeProspect(row)}><Trash2 className="h-4 w-4" /></Button>}
                    </td>
                  </> : <>
                    <td className="px-3 py-2 tabular-nums">{actualEditable ? <FrenchDecimalInput aria-label={`CA réel ${row.nom}`} min={0} decimals={2} value={row.actualCa} onValueChange={(value) => updateActualCa(row.id, value)} className="h-9 w-28" /> : currency(row.actualRecordId ? row.actualCa : null)}</td>
                    <td className="px-3 py-2 tabular-nums">{actualEditable ? <FrenchDecimalInput aria-label={`Marge avant CET ${row.nom}`} decimals={2} allowNegative value={row.actualMargin} onValueChange={(value) => updateActualMargin(row.id, value)} className="h-9 w-28" /> : currency(row.actualRecordId ? row.actualMargin : null)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{currency(row.actualMarginAfterCet)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.hoursBilled === null ? "—" : row.hoursBilled.toLocaleString("fr-FR")}</td>
                    <td className={`px-3 py-2 ${row.confirmed ? "text-emerald-800" : "text-slate-600"}`}>{row.confirmed ? "Confirmé" : row.actualRecordId ? "À valider" : "Aucun réel"}</td>
                  </>}
                </tr>;
              })}
            </tbody>
          </table>
          {!loading && rows.length === 0 && <p className="p-6 text-center text-sm text-slate-600">Aucun établissement pour cette sélection.</p>}
        </div>

        {!isForecast && isAdmin && <p className="text-sm text-slate-600">Les réels liés à l’app agence sont en lecture seule. La saisie CRM reste disponible pour les fiches non rapprochées et les anciennes lignes manuelles.</p>}
        {(isForecast || isAdmin) && <div className="flex flex-wrap justify-end gap-3">
          <Button variant="outline" onClick={() => void saveMonth(false)} disabled={loading || saving || allRows.length === 0}><Save className="mr-2 h-4 w-4" />{isForecast ? "Enregistrer les prévisions" : "Enregistrer le brouillon"}</Button>
          {!isForecast && <Button onClick={() => void saveMonth(true)} disabled={loading || saving || !allRows.some((row) => row.actualRecordId || row.actualCa !== 0 || row.actualMargin !== 0) || monthConfirmed}><CheckCircle2 className="mr-2 h-4 w-4" />{monthConfirmed ? "Résultats validés" : "Valider les résultats du mois"}</Button>}
        </div>}

        <details className="rounded-lg border bg-slate-50 p-4" onToggle={(event) => { if (event.currentTarget.open && history === null && historyState === "idle") void loadHistory(); }}><summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-slate-800"><History className="h-4 w-4 text-[#840404]" />Historique des modifications du mois</summary>{historyState === "loading" && <p className="py-3 text-sm" role="status">Chargement de l’historique…</p>}{historyState === "error" && <div className="mt-3 flex items-center gap-3"><p role="alert" className="text-sm">Historique temporairement indisponible.</p><Button variant="outline" onClick={() => void loadHistory()}>Réessayer</Button></div>}{history && <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[680px] text-sm"><thead className="text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="pb-2">Date</th><th className="pb-2">Élément</th><th className="pb-2">Action</th><th className="pb-2">Auteur</th><th className="pb-2">Source</th></tr></thead><tbody className="divide-y">{history.map((item) => { const changer = Array.isArray(item.changer) ? item.changer[0] : item.changer; return <tr key={item.id}><td className="py-2 tabular-nums">{new Date(item.changed_at).toLocaleString("fr-FR")}</td><td className="py-2">{recordLabel[item.record_type] ?? item.record_type}</td><td className="py-2">{item.operation === "INSERT" ? "Création" : item.operation === "DELETE" ? "Suppression" : "Modification"}</td><td className="py-2">{changer ? `${changer.prenom ?? ""} ${changer.nom ?? ""}`.trim() : "Système"}</td><td className="py-2">{item.change_source === "api_agence" ? "App agence" : "CRM"}</td></tr>; })}</tbody></table>{history.length === 0 && <p className="py-4 text-sm text-slate-500">Aucune modification enregistrée pour ce mois.</p>}</div>}</details>
      </CardContent>}
    </Card>
  );
}
