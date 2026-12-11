// src/pages/Dashboard.tsx
// Dashboard avec 2 sections structurées, navigation semaines et suggestions globales

import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { DashboardStats } from "@/components/DashboardStats";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Calendar,
  Phone,
  Mail,
  MapPin,
  Bell,
  ChevronLeft,
  ChevronRight,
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
import { Badge } from "@/components/ui/badge";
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
        return <Phone className="h-4 w-4 text-blue-600" />;
      case "mailing":
        return <Mail className="h-4 w-4 text-green-600" />;
      case "visite":
        return <MapPin className="h-4 w-4 text-purple-600" />;
      case "rdv":
        return <Calendar className="h-4 w-4 text-orange-600" />;
      default:
        return <Bell className="h-4 w-4 text-gray-600" />;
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

  const renderActionRow = (action: Action) => {
    const dateLabel = format(new Date(action.date_action), "dd MMM", {
      locale: fr,
    });
    const label = getActionLabel(action.type);
    const nom = action.etablissement?.nom || "Établissement inconnu";
    const icon = getActionIcon(action.type);

    return (
      <div
        key={action.id}
        className="flex items-start gap-3 p-3 rounded-lg border border-gray-100 bg-white hover:border-blue-200 hover:shadow-sm transition-all duration-200 cursor-pointer group"
        onClick={() => openEstablishment(action.etablissement_id)}
      >
        <div className="mt-0.5 p-1.5 rounded-lg bg-blue-50 group-hover:bg-blue-100 transition-colors">
          {icon}
        </div>
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-sm truncate text-gray-900 group-hover:text-blue-700 transition-colors">
              {nom}
            </p>
            <span className="text-xs text-gray-500 whitespace-nowrap bg-gray-50 px-2 py-1 rounded-full">
              {dateLabel}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="text-xs font-medium">
              {label}
            </Badge>
          </div>
          {action.commentaire && (
            <p className="text-xs text-gray-600 line-clamp-2 mt-1">
              {action.commentaire}
            </p>
          )}
        </div>
      </div>
    );
  };

  const renderReminderRow = (action: Action) => {
    const baseDate = action.relance_date || action.date_action || "";
    const dateLabel = baseDate
      ? format(new Date(baseDate), "dd MMM", { locale: fr })
      : "";
    const label = getActionLabel(action.type);
    const nom = action.etablissement?.nom || "Établissement inconnu";
    const icon = getActionIcon(action.type);

    return (
      <div
        key={action.id}
        className="flex items-start gap-3 p-3 rounded-lg border border-gray-100 bg-white hover:border-orange-200 hover:shadow-sm transition-all duration-200 cursor-pointer group"
        onClick={() => openEstablishment(action.etablissement_id)}
      >
        <div className="mt-0.5 p-1.5 rounded-lg bg-orange-50 group-hover:bg-orange-100 transition-colors">
          {icon}
        </div>
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-sm truncate text-gray-900 group-hover:text-orange-700 transition-colors">
              {nom}
            </p>
            <span className="text-xs text-gray-500 whitespace-nowrap bg-gray-50 px-2 py-1 rounded-full">
              {dateLabel}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Badge
              variant="secondary"
              className="text-xs font-medium bg-orange-100 text-orange-800"
            >
              Rappel · {label}
            </Badge>
          </div>
          {action.commentaire && (
            <p className="text-xs text-gray-600 line-clamp-2 mt-1">
              {action.commentaire}
            </p>
          )}
        </div>
      </div>
    );
  };

  const getProspectionDaysLabel = (list: Action[]) => {
    const byDayIndex = new Set<number>();
    list.forEach((a) => {
      if (a.type !== "visite" && a.type !== "rdv") return;
      const d = parseISO(a.date_action);
      const idx = d.getDay();
      byDayIndex.add(idx);
    });

    const labels = [
      "Dimanche",
      "Lundi",
      "Mardi",
      "Mercredi",
      "Jeudi",
      "Vendredi",
      "Samedi",
    ];

    const ordered: string[] = [];
    for (let i = 1; i <= 6; i++) {
      if (byDayIndex.has(i)) ordered.push(labels[i]);
    }
    if (byDayIndex.has(0)) ordered.push(labels[0]);

    if (ordered.length === 0) return "Aucune";
    return ordered.join(" - ");
  };

  // Méta pour les semaines (-1, 0, 1) de la synthèse
  const getWeekMeta = () => {
    const today = new Date();
    const todayWeekStart = startOfWeek(today, { weekStartsOn: 1 });
    const baseWeekStart = startOfWeek(
      addWeeks(today, summaryOffset),
      { weekStartsOn: 1 }
    );

    const meta: Record<
      WeekKey,
      { start: Date; weekNumber: number; isCurrentWeek: boolean }
    > = {
      "-1": {
        start: addWeeks(baseWeekStart, -1),
        weekNumber: 0,
        isCurrentWeek: false,
      },
      "0": {
        start: baseWeekStart,
        weekNumber: 0,
        isCurrentWeek: false,
      },
      "1": {
        start: addWeeks(baseWeekStart, 1),
        weekNumber: 0,
        isCurrentWeek: false,
      },
    };

    (Object.keys(meta) as WeekKey[]).forEach((k) => {
      meta[k].weekNumber = getISOWeek(meta[k].start);
      meta[k].isCurrentWeek =
        meta[k].start.getTime() === todayWeekStart.getTime();
    });

    return meta;
  };

  const weekMeta = getWeekMeta();

  const renderWeeklyColumn = (weekKey: WeekKey, title: string) => {
    const list = weeklyActions[weekKey] || [];
    const visites = list.filter((a) => a.type === "visite").length;
    const rdv = list.filter((a) => a.type === "rdv").length;

    const byType: Record<string, Action[]> = {
      phoning: [],
      mailing: [],
      visite: [],
      rdv: [],
    };
    list.forEach((a) => {
      if (!byType[a.type]) byType[a.type] = [];
      byType[a.type].push(a);
    });

    const prospectionDaysLabel = getProspectionDaysLabel(list);
    const meta = weekMeta[weekKey];

    const weekLabel = meta.isCurrentWeek
      ? `Semaine ${meta.weekNumber} – Semaine en cours`
      : `Semaine ${meta.weekNumber}`;

    return (
      <Card className="border border-gray-200 shadow-sm hover:shadow-md transition-shadow.duration-200">
        <CardHeader className="pb-3 bg-gradient-to-r from-gray-50 to-white border-b border-gray-100">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-3 text-sm font-semibold text-gray-900">
              <div className="p-1.5 rounded-lg bg-blue-50">
                <Calendar className="h-4 w-4 text-blue-600" />
              </div>
              <span>{title}</span>
            </CardTitle>
            <Badge variant="outline" className="text-[10px] h-6 px-2">
              {weekLabel}
            </Badge>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm">
              <div className="flex.items-center gap-2 mb-1">
                <div className="p-1 rounded-lg bg-purple-50">
                  <MapPin className="h-3 w-3 text-purple-600" />
                </div>
                <span className="text-xs font-medium text-gray-600">
                  Visites
                </span>
              </div>
              <div className="text-lg font-bold text-gray-900">
                {visites}
              </div>
            </div>
            <div className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm">
              <div className="flex.items-center gap-2 mb-1">
                <div className="p-1 rounded-lg bg-orange-50">
                  <Calendar className="h-3 w-3 text-orange-600" />
                </div>
                <span className="text-xs font-medium text-gray-600">
                  RDV
                </span>
              </div>
              <div className="text-lg font-bold text-gray-900">
                {rdv}
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-4 space-y-4">
          <div className="space-y-1">
            <div className="text-xs font-semibold text-gray-700 mb-2">
              Journées de prospection
            </div>
            <div className="text-sm text-gray-600 bg-gray-50 rounded-lg px-3 py-2">
              {prospectionDaysLabel}
            </div>
          </div>

          <div className="space-y-3">
            {["phoning", "mailing", "visite", "rdv"].map((type) => {
              const arr = byType[type] || [];
              if (arr.length === 0) return null;
              return (
                <div key={type} className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-gray-700">
                    {getActionIcon(type)}
                    <span>{getActionLabel(type)}</span>
                    <Badge variant="outline" className="text-[10px] h-4">
                      {arr.length}
                    </Badge>
                  </div>
                  <ul className="space-y-1">
                    {arr.map((a) => (
                      <li
                        key={a.id}
                        className="text-xs text-gray-600 truncate cursor-pointer hover:text-blue-600 hover:font-medium transition-all.duration-150 pl-4"
                        onClick={() =>
                          openEstablishment(a.etablissement_id)
                        }
                      >
                        {a.etablissement?.nom ||
                          "Établissement inconnu"}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>

          {list.length === 0 && (
            <div className="text-center py-6">
              <div className="text-gray-400 mb-2">📅</div>
              <p className="text-xs text-gray-500">
                Aucune action planifiée
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    );
  };

  if (loadingUserView) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-gray-50 to-blue-50/30">
        <div className="text-center text-gray-600">
          Chargement de la vue utilisateur...
        </div>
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
  const monthCards: { label: string; value: string; icon: typeof Target; color: string }[] = [
    { label: "Objectif CA", value: monthFacts?.objective ?? "…", icon: Target, color: "text-slate-700" },
    { label: "CA planning", value: monthFacts?.planning ?? "…", icon: Calendar, color: "text-orange-600" },
    { label: "Réel ERP", value: monthFacts?.actual ?? "…", icon: TrendingUp, color: "text-client" },
    { label: "Actions réalisées / objectif", value: actionsValue, icon: Bell, color: "text-blue-600" },
  ];

  return (
    <div className="min-h-screen bg-gradient-to-br.from-gray-50 to-blue-50/30 p-6 space-y-8">
      {/* HEADER */}
      <div className="flex flex-col gap-2 mb-2">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-[#840404]/10 rounded-lg">
            <LayoutDashboard className="h-6 w-6 text-[#840404]" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              Tableau de Bord
            </h1>
            <p className="text-slate-600">
              Vue d&apos;ensemble de l&apos;activité commerciale
            </p>
          </div>
        </div>
      </div>

      <section className="space-y-3" aria-label="Mois en cours">
        <h2 className="text-sm font-semibold capitalize text-slate-700">Mois en cours · {monthLabel}</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {monthCards.map((item) => (
            <Card key={item.label}>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">{item.label}</CardTitle>
                <item.icon className={`h-4 w-4 ${item.color}`} />
              </CardHeader>
              <CardContent>
                <div className={`text-2xl font-bold tabular-nums ${item.color}`}>{item.value}</div>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      {/* STATS FULL WIDTH */}
      <DashboardStats
        prospects={stats.prospects}
        clients={stats.clients}
        anciensClients={stats.anciensClients}
      />

      {/* SECTION 1 : SUIVI OPÉRATIONNEL */}
      <section className="space-y-4">
        <Card className="border border-gray-200 shadow-sm">
          <CardHeader className="pb-3 bg-white border-b border-gray-100 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-white shadow-sm border border-gray-200">
                  <Calendar className="h-5 w-5 text-blue-600" />
                </div>
                <div>
                  <h2 className="text-xl font-semibold text-gray-900">
                    Suivi opérationnel
                  </h2>
                  <p className="text-xs text-gray-500">
                    Actions à venir, rappels et suggestions globales
                  </p>
                </div>
              </div>

              {/* Période (pour actions/rappels) */}
              <div className="flex items-center gap-2">
                <div className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-2 py-1 text-xs text-gray-600">
                  <button
                    type="button"
                    onClick={() => setPeriodOffset((o) => o - 1)}
                    className="p-1 rounded-full hover:bg-white"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                  <span className="mx-2 font-medium">
                    {getRangeLabel()}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPeriodOffset((o) => o + 1)}
                    className="p-1 rounded-full hover:bg-white"
                  >
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>
          </CardHeader>

          <CardContent className="pt-4">
            <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
              {/* Actions à venir */}
              <Card className="border border-gray-200 shadow-sm hover:shadow-md transition-shadow duration-200">
                <CardHeader className="pb-3 bg-gradient-to-r from-blue-50 to-white border-b border-gray-100">
                  <div className="flex items-center justify-between">
                    <CardTitle className="flex items-center gap-3 text-base font-semibold text-gray-900">
                      <div className="p-2 rounded-lg bg-blue-100">
                        <Calendar className="h-5 w-5 text-blue-600" />
                      </div>
                      <span>Actions à venir</span>
                    </CardTitle>
                    {upcomingActions.length > 0 && (
                      <Badge className="bg-blue-600 text-white hover:bg-blue-700">
                        {upcomingActions.length}
                      </Badge>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="p-4">
                  {upcomingActions.length === 0 ? (
                    <div className="text-center py-8">
                      <div className="text-gray-400 mb-2">📅</div>
                      <p className="text-sm text-gray-500">
                        Aucune action planifiée sur cette période
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3 max-h-96 overflow-y-auto pr-2">
                      {upcomingActions.map((action) =>
                        renderActionRow(action)
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Rappels */}
              <Card className="border border-gray-200 shadow-sm hover:shadow-md transition-shadow duration-200">
                <CardHeader className="pb-3 bg-gradient-to-r from-orange-50 to.white border-b border-gray-100">
                  <div className="flex items-center justify-between">
                    <CardTitle className="flex items-center gap-3 text-base font-semibold text-gray-900">
                      <div className="p-2 rounded-lg bg-orange-100">
                        <Bell className="h-5 w-5 text-orange-600" />
                      </div>
                      <span>Rappels</span>
                    </CardTitle>
                    {reminders.length > 0 && (
                      <Badge className="bg-orange-600 text-white hover:bg-orange-700">
                        {reminders.length}
                      </Badge>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="p-4">
                  {reminders.length === 0 ? (
                    <div className="text-center py-8">
                      <div className="text-gray-400 mb-2">🔔</div>
                      <p className="text-sm text-gray-500">
                        Aucun rappel sur cette période
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3 max-h-96 overflow-y-auto pr-2">
                      {reminders.map((action) =>
                        renderReminderRow(action)
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Suggestions (globales) */}
              <Card className="border border-gray-200 shadow-sm hover:shadow-md transition-shadow duration-200">
                <CardHeader className="pb-3 bg-gradient-to-r from-amber-50 to-white border-b border-gray-100">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <CardTitle className="flex items-center gap-3 text-base font-semibold text-gray-900">
                        <div className="p-2 rounded-lg bg-amber-100">
                          <Lightbulb className="h-5 w-5 text-amber-600" />
                        </div>
                        <span>Suggestions</span>
                      </CardTitle>
                      {activeSuggestionsCount > 0 && (
                        <Badge className="bg-amber-600 text-white hover:bg-amber-700">
                          {activeSuggestionsCount}
                        </Badge>
                      )}
                    </div>
                    <SuggestionForm onSuccess={refreshAll} />
                  </div>
                </CardHeader>
                <CardContent className="p-4">
                  {suggestions.length === 0 ? (
                    <div className="text-center py-8">
                      <div className="text-gray-400 mb-2">💡</div>
                      <p className="text-sm text-gray-500 mb-4">
                        Aucune suggestion pour le moment
                      </p>
                      {/* ✅ c’est cette ligne qui cassait, corrigée */}
                      <SuggestionForm onSuccess={refreshAll} />
                    </div>
                  ) : (
                    <div className="space-y-3 max-h-96 overflow-y-auto pr-2">
                      {suggestions.map((s) => (
                        <SuggestionCard
                          key={s.id}
                          suggestion={s}
                          onUpdate={refreshAll}
                        />
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* SECTION 2 : SYNTHÈSE D'ACTIVITÉ */}
      <section className="space-y-4">
        <Card className="border border-gray-200 shadow-sm">
          <CardHeader className="pb-3 bg-white border-b border-gray-100 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-white shadow-sm border border-gray-200">
                  <TrendingUp className="h-5 w-5 text-green-600" />
                </div>
                <div>
                  <h2 className="text-xl font-semibold text-gray-900">
                    Synthèse d&apos;activité
                  </h2>
                  <p className="text-xs text-gray-500">
                    Vue hebdomadaire des actions de prospection
                  </p>
                </div>
              </div>

              {/* Navigation semaines pour la synthèse */}
              <div className="flex items-center gap-2">
                <div className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-2 py-1 text-xs text-gray-600">
                  <button
                    type="button"
                    onClick={() => setSummaryOffset((o) => o - 1)}
                    className="p-1 rounded-full hover:bg-white"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                  <span className="mx-2 font-medium">
                    Semaine centrale&nbsp;:{" "}
                    {`Semaine ${weekMeta["0"].weekNumber}${
                      weekMeta["0"].isCurrentWeek
                        ? " – Semaine en cours"
                        : ""
                    }`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSummaryOffset((o) => o + 1)}
                    className="p-1 rounded-full hover:bg.white"
                  >
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>
          </CardHeader>

          <CardContent className="pt-4">
            <div className="grid gap-6 lg:grid-cols-3">
              {renderWeeklyColumn("-1", "Semaine dernière")}
              {renderWeeklyColumn("0", "Semaine en cours")}
              {renderWeeklyColumn("1", "Semaine prochaine")}
            </div>
          </CardContent>
        </Card>
      </section>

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
