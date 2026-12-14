// src/pages/Dashboard.tsx
// Dashboard avec 2 sections structurées, navigation semaines et suggestions globales

import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { DashboardStats } from "@/components/DashboardStats";
import { ACTION_TONS, CountPill, EmptyState, KpiCard, PageHeader, PeriodNav, SectionPanel, StatTile, TEINTES, type Ton } from "@/components/premium";
import {
  Calendar,
  Phone,
  Mail,
  MapPin,
  Bell,
  Lightbulb,
  TrendingUp,
  LayoutDashboard,
  Target,
} from "lucide-react";
import {
  format,
  startOfWeek,
  endOfWeek,
  addWeeks,
  startOfMonth,
  endOfMonth,
  addMonths,
  parseISO,
  getISOWeek,
} from "date-fns";
import { fr } from "date-fns/locale";
import { SuggestionCard } from "@/components/SuggestionCard";
import { SuggestionForm } from "@/components/SuggestionForm";
import { EstablishmentSheet } from "@/components/EstablishmentSheet";
import { useUserView } from "@/contexts/UserViewContext";
import { readPortfolioPages } from "@/lib/portfolio";
import { planningLabel } from "@/lib/reporting-finance";
import { loadCommercialMonthFacts } from "@/lib/current-month-facts";

interface Stats {
  prospects: number;
  clients: number;
  anciensClients: number;
}

interface Action {
  id: string;
  type: string;
  date_action: string;
  relance_date?: string | null;
  commentaire?: string | null;
  etablissement_id?: string | null;
  etablissement: {
    nom: string;
  } | null;
}

interface Suggestion {
  id: string;
  titre: string;
  description: string | null;
  type:
    | "suggestion"
    | "idee"
    | "prospect_a_verifier"
    | "info_commerciale";
  statut: "a_traiter" | "en_cours" | "traite";
  priorite: "basse" | "normale" | "haute";
  created_at: string;
  etablissement_id: string | null;
}

type WeekKey = "-1" | "0" | "1";

interface MonthFacts {
  objective: string;
  planning: string;
  actual: string;
  actionTarget: number | null;
  actionsReady: boolean;
}

interface ProfileMonth {
  id: string;
  objectifs_financiers: { objectif_ca: number }[] | null;
  previsions_clients: { chiffre_affaires_estime_planning: number; planning_synced_at: string | null }[] | null;
  performances_clients: { chiffre_affaires: number; statut_cloture: string }[] | null;
}

const euros = (value: number) => value.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });

type LooseResult = { data: unknown; error: { message: string } | null };
type LooseQuery = PromiseLike<LooseResult> & {
  select: (columns: string) => LooseQuery;
  eq: (column: string, value: string) => LooseQuery;
  not: (column: string, operator: "is", value: null) => LooseQuery;
  order: (column: string) => {
    range: (from: number, to: number) => PromiseLike<{ data: Record<string, number | null>[] | null; error: { message: string } | null }>;
  };
};

const looseFrom = (table: string) =>
  (supabase as unknown as { from: (name: string) => LooseQuery }).from(table);

async function loadMonthRowsDirect(period: string, scopedId: string | null) {
  const load = (table: "objectifs_financiers" | "previsions_clients" | "performances_clients", columns: string) =>
    readPortfolioPages<Record<string, number | null>>((from, to) => {
      let query = looseFrom(table).select(columns).eq("period_code", period);
      if (scopedId) query = query.eq("user_id", scopedId);
      else if (table !== "objectifs_financiers") query = query.not("user_id", "is", null);
      if (table === "previsions_clients") query = query.not("planning_synced_at", "is", null);
      if (table === "performances_clients") query = query.eq("statut_cloture", "confirme");
      return query.order("id").range(from, to);
    });
  const [objectives, planning, actuals] = await Promise.all([
    load("objectifs_financiers", "objectif_ca"),
    load("previsions_clients", "chiffre_affaires_estime_planning"),
    load("performances_clients", "chiffre_affaires"),
  ]);
  return {
    objectiveRows: objectives.length,
    objectiveSum: objectives.reduce((total, row) => total + Number(row.objectif_ca ?? 0), 0),
    planningRows: planning.length,
    planningSum: planning.reduce((total, row) => total + Number(row.chiffre_affaires_estime_planning ?? 0), 0),
    confirmedRows: actuals.length,
    actualSum: actuals.reduce((total, row) => total + Number(row.chiffre_affaires ?? 0), 0),
  };
}

function pageMonthRows(
  period: string,
  scopedId: string | null,
  table: "previsions_clients" | "performances_clients",
  columns: string,
) {
  return readPortfolioPages<Record<string, number>>((from, to) => {
    let query = supabase.from(table).select(columns).eq("period_code", period);
    query = scopedId ? query.eq("user_id", scopedId) : query.not("user_id", "is", null);
    if (table === "previsions_clients") query = query.not("planning_synced_at", "is", null);
    if (table === "performances_clients") query = query.eq("statut_cloture", "confirme");
    return query.order("id").range(from, to);
  });
}

const Dashboard = () => {
  const { selectedUserId, loadingUserView } = useUserView() as any;
  const isGlobalView = selectedUserId === "tous";

  const [stats, setStats] = useState<Stats>({
    prospects: 0,
    clients: 0,
    anciensClients: 0,
  });

  const [upcomingActions, setUpcomingActions] = useState<Action[]>([]);
  const [reminders, setReminders] = useState<Action[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);

  const [viewMode] = useState<"week" | "month">("week");
  const [periodOffset, setPeriodOffset] = useState(0);

  const [weeklyActions, setWeeklyActions] = useState<
    Record<WeekKey, Action[]>
  >({
    "-1": [],
    "0": [],
    "1": [],
  });

  // Offset pour la synthèse d’activité (section du bas)
  const [summaryOffset, setSummaryOffset] = useState(0);

  const [selectedEstablishmentId, setSelectedEstablishmentId] =
    useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [monthFacts, setMonthFacts] = useState<MonthFacts | null>(null);
  const [monthActionsDone, setMonthActionsDone] = useState<number | "error" | null>(null);

  const applyUserFilter = (query: any) => {
    if (isGlobalView || !selectedUserId || selectedUserId === "tous") {
      return query;
    }
    return query.eq("user_id", selectedUserId);
  };

  useEffect(() => {
    if (!selectedUserId || loadingUserView) return;
    void fetchStats();
  }, [selectedUserId, loadingUserView]);

  useEffect(() => {
    if (!selectedUserId || loadingUserView) return;
    fetchActionsAndReminders();
    fetchSuggestions();
    fetchWeeklyActivity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, periodOffset, selectedUserId, loadingUserView, summaryOffset]);

  useEffect(() => {
    if (!selectedUserId || loadingUserView) return;
    let cancelled = false;
    const period = format(new Date(), "yyyy-MM");
    const scopedId = isGlobalView ? null : selectedUserId;
    setMonthFacts(null);

    const loadMonthFacts = async () => {
      if (scopedId) {
        try {
          const facts = await loadCommercialMonthFacts(scopedId);
          if (cancelled) return;
          setMonthFacts({
            objective: facts.objective,
            planning: facts.planning,
            actual: facts.actual,
            actionTarget: facts.actionTarget,
            actionsReady: facts.actionsReady,
          });
          setMonthActionsDone(facts.actionsDone);
        } catch (error) {
          console.error("Impossible de charger la carte du mois", error);
          if (!cancelled) setMonthFacts({ objective: "Indisponible", planning: "Indisponible", actual: "Indisponible", actionTarget: null, actionsReady: false });
        }
        return;
      }
      const profilesQuery = looseFrom("profiles")
        .select(`
          id,
          objectifs_financiers!objectifs_financiers_user_id_fkey(objectif_ca),
          previsions_clients!previsions_clients_user_id_fkey(chiffre_affaires_estime_planning, planning_synced_at),
          performances_clients!performances_clients_user_id_fkey(chiffre_affaires, statut_cloture)
        `)
        .eq("objectifs_financiers.period_code", period)
        .eq("previsions_clients.period_code", period)
        .eq("performances_clients.period_code", period);
      let targetsQuery = looseFrom("objectifs_actions")
        .select("objectif")
        .eq("period_code", period)
        .eq("period_type", "mois");
      const scopedProfiles = scopedId ? profilesQuery.eq("id", scopedId) : profilesQuery;
      if (scopedId) targetsQuery = targetsQuery.eq("user_id", scopedId);

      const [profileResult, targetResult] = await Promise.all([scopedProfiles, targetsQuery]);
      if (cancelled) return;
      if (profileResult.error) {
        console.error("Impossible de charger la carte du mois", profileResult.error);
        try {
          const direct = await loadMonthRowsDirect(period, scopedId);
          if (cancelled) return;
          const targets = targetResult.error ? null : (targetResult.data ?? []) as { objectif: number | null }[];
          setMonthFacts({
            objective: direct.objectiveRows > 0 ? euros(direct.objectiveSum) : "Pas d'objectif",
            planning: planningLabel(direct.planningRows > 0 ? direct.planningSum : null, euros),
            actual: direct.confirmedRows > 0 ? euros(direct.actualSum) : "Non clôturé",
            actionTarget: targets === null ? null : targets.length > 0 ? targets.reduce((total, row) => total + Number(row.objectif ?? 0), 0) : null,
            actionsReady: !targetResult.error,
          });
        } catch (error) {
          console.error("Impossible de charger la carte du mois", error);
          if (!cancelled) setMonthFacts({ objective: "Indisponible", planning: "Indisponible", actual: "Indisponible", actionTarget: null, actionsReady: false });
        }
        return;
      }

      const profiles = (profileResult.data ?? []) as ProfileMonth[];
      let objectiveRows = 0;
      let objectiveSum = 0;
      let planningRows = 0;
      let planningSum = 0;
      let confirmedRows = 0;
      let actualSum = 0;
      for (const profile of profiles) {
        for (const row of profile.objectifs_financiers ?? []) {
          objectiveRows += 1;
          objectiveSum += Number(row.objectif_ca);
        }
        for (const row of profile.previsions_clients ?? []) {
          if (!row.planning_synced_at) continue;
          planningRows += 1;
          planningSum += Number(row.chiffre_affaires_estime_planning);
        }
        for (const row of profile.performances_clients ?? []) {
          if (row.statut_cloture !== "confirme") continue;
          confirmedRows += 1;
          actualSum += Number(row.chiffre_affaires);
        }
      }

      if (profiles.some((profile) => (profile.previsions_clients?.length ?? 0) >= 1000)) {
        const rows = await pageMonthRows(period, scopedId, "previsions_clients", "chiffre_affaires_estime_planning, planning_synced_at");
        planningRows = rows.length;
        planningSum = rows.reduce((total, row) => total + Number(row.chiffre_affaires_estime_planning), 0);
      }
      if (profiles.some((profile) => (profile.performances_clients?.length ?? 0) >= 1000)) {
        const rows = await pageMonthRows(period, scopedId, "performances_clients", "chiffre_affaires");
        confirmedRows = rows.length;
        actualSum = rows.reduce((total, row) => total + Number(row.chiffre_affaires), 0);
      }
      if (cancelled) return;

      const targets = targetResult.error ? null : (targetResult.data ?? []) as { objectif: number | null }[];
      if (targetResult.error) console.error("Impossible de charger les objectifs d'actions", targetResult.error);
      setMonthFacts({
        objective: objectiveRows > 0 ? euros(objectiveSum) : "Pas d'objectif",
        planning: planningLabel(planningRows > 0 ? planningSum : null, euros),
        actual: confirmedRows > 0 ? euros(actualSum) : "Non clôturé",
        actionTarget: targets === null ? null : targets.length > 0 ? targets.reduce((total, row) => total + Number(row.objectif ?? 0), 0) : null,
        actionsReady: !targetResult.error,
      });
    };

    void loadMonthFacts();
    return () => { cancelled = true; };
  }, [selectedUserId, loadingUserView, isGlobalView]);

  const activeSuggestionsCount = suggestions.filter(
    (s) => s.statut !== "traite"
  ).length;

  const fetchStats = async () => {
    const countEstablishments = async (
      statut: "prospect" | "client" | "ancien_client",
      ownerColumn: "commercial_id"
    ) => {
      let query = supabase
        .from("establishments")
        .select("id", { count: "exact", head: true })
        .eq("actif", true)
        .eq("statut", statut);
      if (!isGlobalView) query = query.eq(ownerColumn, selectedUserId);
      const { count, error } = await query;
      if (error) throw error;
      return count ?? 0;
    };

    try {
      const [prospects, clients, anciensClients] = await Promise.all([
        countEstablishments("prospect", "commercial_id"),
        countEstablishments("client", "commercial_id"),
        countEstablishments("ancien_client", "commercial_id"),
      ]);
      setStats({ prospects, clients, anciensClients });
    } catch (error) {
      console.error("Impossible de charger les compteurs du tableau de bord", error);
    }
  };

  const getRangeForView = () => {
    const today = new Date();
    const base = addWeeks(
      startOfWeek(today, { weekStartsOn: 1 }),
      periodOffset
    );
    const start = base;
    const end = endOfWeek(base, { weekStartsOn: 1 });
    return { start, end };
  };

  const getRangeLabel = () => {
    const { start, end } = getRangeForView();
    const thisWeekStart = startOfWeek(new Date(), { weekStartsOn: 1 });
    const diff =
      (start.getTime() - thisWeekStart.getTime()) /
      (7 * 24 * 3600 * 1000);
    if (diff === 0) return "Semaine en cours";
    if (diff === -1) return "Semaine dernière";
    if (diff === 1) return "Semaine prochaine";
    return `Semaine du ${format(start, "dd/MM", {
      locale: fr,
    })} au ${format(end, "dd/MM", { locale: fr })}`;
  };

  const fetchActionsAndReminders = async () => {
    const { start, end } = getRangeForView();
    const startStr = format(start, "yyyy-MM-dd");
    const endStr = format(end, "yyyy-MM-dd");

    // Actions à venir
    let actionsQuery = supabase
      .from("actions")
      .select(
        "id, type, date_action, commentaire, etablissement_id, etablissement:establishments(nom)"
      )
      .eq("statut_action", "a_venir")
      .gte("date_action", startStr)
      .lte("date_action", endStr)
      .order("date_action", { ascending: true });

    actionsQuery = applyUserFilter(actionsQuery);
    const { data: actionsData } = await actionsQuery;
    setUpcomingActions((actionsData || []) as Action[]);

    // Rappels
    let reminderQuery = supabase
      .from("actions")
      .select(
        "id, type, date_action, relance_date, commentaire, etablissement_id, etablissement:establishments(nom)"
      )
      .eq("statut_action", "a_relancer")
      .gte("relance_date", startStr)
      .lte("relance_date", endStr)
      .order("relance_date", { ascending: true });

    reminderQuery = applyUserFilter(reminderQuery);
    const { data: reminderData } = await reminderQuery;
    setReminders((reminderData || []) as Action[]);
  };

  const fetchSuggestions = async () => {
    // Suggestions VUES PAR TOUS : pas de filtre user ici
    const { data } = await supabase
      .from("suggestions")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(50);

    setSuggestions((data || []) as Suggestion[]);
  };

  const fetchWeeklyActivity = async () => {
    const today = new Date();
    setMonthActionsDone(null);

    // base = semaine centrale (offset)
    const baseWeekStart = startOfWeek(addWeeks(today, summaryOffset), {
      weekStartsOn: 1,
    });
    const weekMinus1Start = addWeeks(baseWeekStart, -1);
    const weekPlus1End = endOfWeek(addWeeks(baseWeekStart, 1), {
      weekStartsOn: 1,
    });

    const monthStart = startOfMonth(today);
    const monthEnd = endOfMonth(today);
    const fetchStart = weekMinus1Start < monthStart ? weekMinus1Start : monthStart;
    const fetchEnd = weekPlus1End > monthEnd ? weekPlus1End : monthEnd;
    const startStr = format(fetchStart, "yyyy-MM-dd");
    const endStr = format(fetchEnd, "yyyy-MM-dd");
    const monthStartStr = format(monthStart, "yyyy-MM-dd");
    const monthEndStr = format(monthEnd, "yyyy-MM-dd");
    const weekStartStr = format(weekMinus1Start, "yyyy-MM-dd");
    const weekEndStr = format(weekPlus1End, "yyyy-MM-dd");

    let query = supabase
      .from("actions")
      .select(
        "id, type, date_action, statut_action, commentaire, etablissement_id, etablissement:establishments(nom)"
      )
      .gte("date_action", startStr)
      .lte("date_action", endStr)
      .order("date_action", { ascending: true });

    query = applyUserFilter(query);
    const { data, error } = await query;
    if (error) {
      console.error("Impossible de compter les actions du mois", error);
      setMonthActionsDone("error");
      return;
    }

    const buckets: Record<WeekKey, Action[]> = {
      "-1": [],
      "0": [],
      "1": [],
    };
    let doneThisMonth = 0;

    (data as any[] | null)?.forEach((a) => {
      const day = String(a.date_action).slice(0, 10);
      if (a.statut_action === "effectue" && day >= monthStartStr && day <= monthEndStr) doneThisMonth += 1;
      if (day < weekStartStr || day > weekEndStr) return;
      const d = parseISO(a.date_action);
      const diffDays = Math.floor(
        (d.getTime() - baseWeekStart.getTime()) / (24 * 3600 * 1000)
      );
      const weekOffset: -1 | 0 | 1 =
        diffDays < 0 ? -1 : diffDays > 6 ? 1 : 0;
      const key = String(weekOffset) as WeekKey;
      buckets[key].push(a as Action);
    });

    setWeeklyActions(buckets);
    setMonthActionsDone(doneThisMonth);
  };

  const getActionIcon = (type: string) => {
    switch (type) {
      case "phoning":
        return <Phone className="h-3.5 w-3.5" />;
      case "mailing":
        return <Mail className="h-3.5 w-3.5" />;
      case "visite":
        return <MapPin className="h-3.5 w-3.5" />;
      case "rdv":
        return <Calendar className="h-3.5 w-3.5" />;
      default:
        return <Bell className="h-3.5 w-3.5" />;
    }
  };

  const getActionLabel = (type: string) => {
    const labels: Record<string, string> = {
      phoning: "Phoning",
      mailing: "Mailing",
      visite: "Visite",
      rdv: "Rdv",
    };
    return labels[type] || type;
  };

  const openEstablishment = (establishmentId?: string | null) => {
    if (!establishmentId) return;
    setSelectedEstablishmentId(establishmentId);
    setSheetOpen(true);
  };

  const refreshAll = () => {
    fetchStats();
    if (selectedUserId) {
      fetchActionsAndReminders();
      fetchWeeklyActivity();
      fetchSuggestions();
    }
  };

  const renderActionItem = (action: Action, reminder: boolean) => {
    const baseDate = reminder ? action.relance_date || action.date_action || "" : action.date_action;
    const date = baseDate ? new Date(baseDate) : null;
    const label = getActionLabel(action.type);
    const nom = action.etablissement?.nom || "Établissement inconnu";
    const tone = reminder ? "orange" : ACTION_TONS[action.type] ?? "ardoise";
    const teinte = TEINTES[tone];

    return (
      <button
        type="button"
        key={action.id}
        className="group flex w-full items-start gap-3 rounded-xl border border-slate-100 bg-white p-3 text-left transition hover:border-slate-200 hover:shadow-[0_6px_16px_-10px_rgba(15,23,42,0.25)]"
        onClick={() => openEstablishment(action.etablissement_id)}
      >
        <span className="flex w-11 shrink-0 flex-col items-center rounded-lg py-1" style={{ background: teinte.fond, color: teinte.texte }}>
          <span className="text-[16px] font-black leading-none tabular-nums">{date ? format(date, "dd") : "–"}</span>
          <span className="mt-0.5 text-[9.5px] font-extrabold uppercase tracking-wide">{date ? format(date, "MMM", { locale: fr }).replace(".", "") : ""}</span>
        </span>
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block truncate text-[13.5px] font-bold text-slate-800 group-hover:text-slate-950">{nom}</span>
          <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ background: teinte.fond, color: teinte.texte }}>
            {getActionIcon(action.type)}
            {reminder ? `Rappel · ${label}` : label}
          </span>
          {action.commentaire && (
            <span className="block text-[12px] leading-snug text-slate-500 line-clamp-2">{action.commentaire}</span>
          )}
        </span>
      </button>
    );
  };

  const getProspectionDaysLabel = (list: Action[]) => {
    const byDayIndex = new Set<number>();
    list.forEach((a) => {
      if (a.type !== "visite" && a.type !== "rdv") return;
      byDayIndex.add(parseISO(a.date_action).getDay());
    });
    const labels = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
    const ordered: string[] = [];
    for (let i = 1; i <= 6; i++) if (byDayIndex.has(i)) ordered.push(labels[i]);
    if (byDayIndex.has(0)) ordered.push(labels[0]);
    return ordered.length === 0 ? "Aucune" : ordered.join(" · ");
  };

  // Méta pour les semaines (-1, 0, 1) de la synthèse
  const getWeekMeta = () => {
    const today = new Date();
    const todayWeekStart = startOfWeek(today, { weekStartsOn: 1 });
    const baseWeekStart = startOfWeek(addWeeks(today, summaryOffset), { weekStartsOn: 1 });
    const meta: Record<WeekKey, { start: Date; weekNumber: number; isCurrentWeek: boolean }> = {
      "-1": { start: addWeeks(baseWeekStart, -1), weekNumber: 0, isCurrentWeek: false },
      "0": { start: baseWeekStart, weekNumber: 0, isCurrentWeek: false },
      "1": { start: addWeeks(baseWeekStart, 1), weekNumber: 0, isCurrentWeek: false },
    };
    (Object.keys(meta) as WeekKey[]).forEach((k) => {
      meta[k].weekNumber = getISOWeek(meta[k].start);
      meta[k].isCurrentWeek = meta[k].start.getTime() === todayWeekStart.getTime();
    });
    return meta;
  };

  const weekMeta = getWeekMeta();

  const renderWeeklyColumn = (weekKey: WeekKey, title: string) => {
    const list = weeklyActions[weekKey] || [];
    const visites = list.filter((a) => a.type === "visite").length;
    const rdv = list.filter((a) => a.type === "rdv").length;
    const byType: Record<string, Action[]> = { phoning: [], mailing: [], visite: [], rdv: [] };
    list.forEach((a) => {
      if (!byType[a.type]) byType[a.type] = [];
      byType[a.type].push(a);
    });
    const meta = weekMeta[weekKey];
    const debut = meta.start;
    const fin = addWeeks(debut, 1);
    fin.setDate(fin.getDate() - 1);

    return (
      <div className={`flex flex-col overflow-hidden rounded-2xl border bg-white ${meta.isCurrentWeek ? "border-slate-300 shadow-[0_10px_24px_-16px_rgba(15,23,42,0.35)]" : "border-slate-200/80"}`}>
        <div className={`flex items-center justify-between gap-2 px-4 py-3 ${meta.isCurrentWeek ? "bg-[#1F2937] text-white" : "border-b border-slate-100 bg-[#F8FAFC]"}`}>
          <div className="min-w-0">
            <p className={`text-[13.5px] font-black ${meta.isCurrentWeek ? "text-white" : "text-slate-800"}`}>{title}</p>
            <p className={`text-[11.5px] font-semibold ${meta.isCurrentWeek ? "text-white/60" : "text-slate-400"}`}>
              S{meta.weekNumber} · {format(debut, "dd MMM", { locale: fr })} → {format(fin, "dd MMM", { locale: fr })}
            </p>
          </div>
          <CountPill dark={meta.isCurrentWeek}>{list.length}</CountPill>
        </div>
        <div className="flex flex-1 flex-col gap-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            <StatTile icon={<MapPin />} value={visites} label="Visites" tone="vert" />
            <StatTile icon={<Calendar />} value={rdv} label="RDV" tone="orange" />
          </div>
          <div className="rounded-xl bg-[#F5F7FA] px-3 py-2">
            <p className="text-[10.5px] font-extrabold uppercase tracking-[0.08em] text-slate-400">Journées de prospection</p>
            <p className="mt-0.5 text-[12.5px] font-semibold text-slate-700">{getProspectionDaysLabel(list)}</p>
          </div>
          {list.length === 0 ? (
            <EmptyState icon={<Calendar />} text="Aucune action planifiée" />
          ) : (
            <div className="space-y-3">
              {["phoning", "mailing", "visite", "rdv"].map((type) => {
                const arr = byType[type] || [];
                if (arr.length === 0) return null;
                const t = TEINTES[ACTION_TONS[type] ?? "ardoise"];
                return (
                  <div key={type} className="space-y-1.5">
                    <div className="flex items-center gap-2 text-[12px] font-extrabold text-slate-700">
                      <span className="grid h-6 w-6 place-items-center rounded-md" style={{ background: t.fond, color: t.texte }}>{getActionIcon(type)}</span>
                      <span>{getActionLabel(type)}</span>
                      <span className="ml-auto text-[11px] font-extrabold tabular-nums text-slate-400">{arr.length}</span>
                    </div>
                    <ul className="space-y-0.5 pl-8">
                      {arr.map((a) => (
                        <li key={a.id}>
                          <button type="button" onClick={() => openEstablishment(a.etablissement_id)}
                            className="block w-full truncate text-left text-[12.5px] font-medium text-slate-500 hover:text-slate-900">
                            {a.etablissement?.nom || "Établissement inconnu"}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  };

  if (loadingUserView) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p role="status" className="text-sm font-semibold text-slate-500">Chargement de la vue utilisateur…</p>
      </div>
    );
  }

  const monthLabel = format(new Date(), "MMMM yyyy", { locale: fr });
  const actionsValue = monthFacts === null || monthActionsDone === null
    ? "…"
    : monthActionsDone === "error" || !monthFacts.actionsReady
      ? "Indisponible"
      : monthFacts.actionTarget === null
        ? "Pas d'objectif"
        : `${monthActionsDone} / ${monthFacts.actionTarget}`;
  const monthCards: { label: string; value: string; sublabel: string; icon: JSX.Element; tone: Ton }[] = [
    { label: "Objectif CA", value: monthFacts?.objective ?? "…", sublabel: "objectif du mois", icon: <Target />, tone: "ardoise" },
    { label: "CA planning", value: monthFacts?.planning ?? "…", sublabel: "estimation issue du planning", icon: <Calendar />, tone: "orange" },
    { label: "Réel ERP", value: monthFacts?.actual ?? "…", sublabel: "connu après clôture du mois", icon: <TrendingUp />, tone: "vert" },
    { label: "Actions réalisées", value: actionsValue, sublabel: "réalisées / objectif du mois", icon: <Bell />, tone: "bleu" },
  ];

  const sectionPeriod = (
    <PeriodNav dark label={getRangeLabel()} onPrevious={() => setPeriodOffset((o) => o - 1)} onNext={() => setPeriodOffset((o) => o + 1)}
      onToday={() => setPeriodOffset(0)} isCurrent={periodOffset === 0} previousLabel="Semaine précédente" nextLabel="Semaine suivante" />
  );
  const summaryPeriod = (
    <PeriodNav dark label={`Semaine ${weekMeta["0"].weekNumber}`} detail={weekMeta["0"].isCurrentWeek ? "semaine en cours au centre" : "semaine centrale"}
      onPrevious={() => setSummaryOffset((o) => o - 1)} onNext={() => setSummaryOffset((o) => o + 1)}
      onToday={() => setSummaryOffset(0)} isCurrent={summaryOffset === 0} previousLabel="Semaine précédente" nextLabel="Semaine suivante" />
  );

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-6">
      <PageHeader icon={<LayoutDashboard />} title="Tableau de bord" subtitle="Vue d’ensemble de l’activité commerciale" />

      <section className="space-y-3" aria-label="Mois en cours">
        <h2 className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-slate-400">Mois en cours · <span className="capitalize">{monthLabel}</span></h2>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {monthCards.map((item) => (
            <KpiCard key={item.label} label={item.label} value={item.value} sublabel={item.sublabel} icon={item.icon} tone={item.tone} />
          ))}
        </div>
      </section>

      <DashboardStats prospects={stats.prospects} clients={stats.clients} anciensClients={stats.anciensClients} />

      <SectionPanel icon={<Calendar />} title="Suivi opérationnel" subtitle="Actions à venir, rappels et suggestions" actions={sectionPeriod}>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <SectionPanel light icon={<Calendar />} title="Actions à venir" actions={upcomingActions.length > 0 ? <CountPill tone="bleu">{upcomingActions.length}</CountPill> : undefined}>
            {upcomingActions.length === 0 ? (
              <EmptyState icon={<Calendar />} text="Aucune action planifiée sur cette période" />
            ) : (
              <div className="max-h-96 space-y-2 overflow-y-auto pr-1">{upcomingActions.map((action) => renderActionItem(action, false))}</div>
            )}
          </SectionPanel>

          <SectionPanel light icon={<Bell />} title="Rappels" actions={reminders.length > 0 ? <CountPill tone="orange">{reminders.length}</CountPill> : undefined}>
            {reminders.length === 0 ? (
              <EmptyState icon={<Bell />} text="Aucun rappel sur cette période" />
            ) : (
              <div className="max-h-96 space-y-2 overflow-y-auto pr-1">{reminders.map((action) => renderActionItem(action, true))}</div>
            )}
          </SectionPanel>

          <SectionPanel light icon={<Lightbulb />} title="Suggestions"
            actions={<>{activeSuggestionsCount > 0 ? <CountPill tone="orange">{activeSuggestionsCount}</CountPill> : null}<SuggestionForm onSuccess={refreshAll} /></>}>
            {suggestions.length === 0 ? (
              <EmptyState icon={<Lightbulb />} text="Aucune suggestion pour le moment" />
            ) : (
              <div className="max-h-96 space-y-3 overflow-y-auto pr-1">
                {suggestions.map((s) => <SuggestionCard key={s.id} suggestion={s} onUpdate={refreshAll} />)}
              </div>
            )}
          </SectionPanel>
        </div>
      </SectionPanel>

      <SectionPanel icon={<TrendingUp />} title="Synthèse d’activité" subtitle="Actions de prospection, semaine par semaine" actions={summaryPeriod}>
        <div className="grid gap-4 lg:grid-cols-3">
          {renderWeeklyColumn("-1", "Semaine précédente")}
          {renderWeeklyColumn("0", "Semaine centrale")}
          {renderWeeklyColumn("1", "Semaine suivante")}
        </div>
      </SectionPanel>

      <EstablishmentSheet
        establishmentId={selectedEstablishmentId}
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        onUpdate={refreshAll}
      />
    </div>
  );
};

export default Dashboard;
