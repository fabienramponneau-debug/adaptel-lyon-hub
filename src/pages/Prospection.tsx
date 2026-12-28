// src/pages/Prospection.tsx - Finalisé (Header, Filtre User, Stabilité)
import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  format,
  startOfWeek,
  addWeeks,
  addDays,
  isSameDay,
  parseISO,
  getISOWeek,
  isToday,
} from "date-fns";
import { fr } from "date-fns/locale";
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Phone,
  Mail,
  MapPin,
  Calendar as CalendarIcon,
  Bell,
  FileSignature,
  Lightbulb,
  Target,
  X,
} from "lucide-react";
import { ACTION_TONS, CountPill, EmptyState, PageHeader, PeriodNav, SectionPanel, StatTile, TEINTES } from "@/components/premium";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";

import { ActionForm } from "@/components/ActionForm";
import { SuggestionCard } from "@/components/SuggestionCard";
import { SuggestionForm } from "@/components/SuggestionForm";
import { ConventionsListe, useConventions } from "@/components/ConventionsSuivi";
import { EstablishmentSheet } from "@/components/EstablishmentSheet";
import { useUserView } from "@/contexts/UserViewContext"; // Import du contexte UserView

interface Action {
  id: string;
  type: "phoning" | "mailing" | "visite" | "rdv";
  date_action: string;
  relance_date?: string | null;
  commentaire: string | null;
  etablissement_id: string | null;
  etablissement: { nom: string } | null;
}

interface Suggestion {
  id: string;
  titre: string;
  description: string | null;
  type: "suggestion" | "idee" | "prospect_a_verifier" | "info_commerciale";
  statut: "a_traiter" | "en_cours" | "traite";
  priorite: "basse" | "normale" | "haute";
  created_at: string;
  etablissement_id: string | null;
}

const Prospection = () => {
  const { selectedUserId, loadingUserView } = useUserView() as any; // Cast à 'any' pour la stabilité
  const isGlobalView = selectedUserId === "tous";

  const [currentWeekStart, setCurrentWeekStart] = useState<Date>(
    startOfWeek(new Date(), { weekStartsOn: 1 })
  );

  // Correction TS2589: Cast à 'any'
  const [actions, setActions] = useState<Action[] | any>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[] | any>([]);
  const [reminders, setReminders] = useState<Action[] | any>([]);

  const [actionFormOpen, setActionFormOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>("");

  const [selectedEstablishmentId, setSelectedEstablishmentId] =
    useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const [typeFilter, setTypeFilter] = useState<
    ("phoning" | "mailing" | "visite" | "rdv")[]
  >(["phoning", "mailing", "visite", "rdv"]);

  const [tab, setTab] = useState<"calendar" | "suggestions" | "reminders" | "conventions">(
    "calendar"
  );

  const conventions = useConventions(null, !loadingUserView && !!selectedUserId);
  const conventionsVisibles = conventions.items.filter((item) => isGlobalView || item.commercialId === selectedUserId);
  const conventionsARelancer = conventionsVisibles.filter((item) => item.toFollowUp).length;

  // Fonction pour appliquer le filtre utilisateur
  const applyUserFilter = (query: any) => {
    if (isGlobalView || !selectedUserId || selectedUserId === 'tous') {
        return query;
    }
    return query.eq('user_id', selectedUserId);
  };

  // Ajout de la fonction refreshAll pour les mises à jour propres
  const refreshAll = () => {
    if (selectedUserId) {
        const userIdToFilter = isGlobalView ? null : selectedUserId;
        fetchActions(userIdToFilter);
        fetchSuggestions(userIdToFilter);
        fetchReminders(userIdToFilter);
    }
  };


  // useEffect pour charger les actions, suggestions et rappels
  useEffect(() => {
    if (loadingUserView || !selectedUserId) return;
    
    const userIdToFilter = isGlobalView ? null : selectedUserId;

    fetchActions(userIdToFilter);
    fetchSuggestions(userIdToFilter);
    fetchReminders(userIdToFilter);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentWeekStart, selectedUserId, loadingUserView]);

  
  const fetchActions = async (userIdToFilter: string | null) => {
    const start = currentWeekStart;
    const end = addDays(currentWeekStart, 13); // 2 semaines

    const startStr = format(start, "yyyy-MM-dd");
    const endStr = format(end, "yyyy-MM-dd");

    let query = supabase
      .from("actions")
      .select(
        "id, type, date_action, commentaire, etablissement_id, etablissement:establishments(nom)"
      );
      
    if (userIdToFilter) {
        query = query.eq('user_id', userIdToFilter);
    }
    
    const { data, error } = await query
      .gte("date_action", startStr)
      .lte("date_action", endStr)
      .order("date_action", { ascending: true });

    if (!error && data) {
      setActions(data as any);
    }
  };

  const fetchSuggestions = async (userIdToFilter: string | null) => {
    let query = supabase
      .from("suggestions")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);
      
    if (userIdToFilter) {
        query = query.eq('created_by', userIdToFilter); 
    }
    
    const { data } = await query;
    setSuggestions((data as any) || []);
  };

  const fetchReminders = async (userIdToFilter: string | null) => {
    let query = supabase
      .from("actions")
      .select(
        "id, type, date_action, relance_date, commentaire, etablissement_id, etablissement:establishments(nom)"
      )
      .eq("statut_action", "a_relancer");
      
    if (userIdToFilter) {
        query = query.eq('user_id', userIdToFilter);
    }

    const { data } = await query
      .order("relance_date", { ascending: true });

    setReminders((data as any) || []);
  };

  const toggleType = (type: "phoning" | "mailing" | "visite" | "rdv") => {
    setTypeFilter((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  };

  // Correction de la vérification de type ici
  const filteredActions = actions.filter((a: any) => typeFilter.includes(a.type));

  const navigateWeek = (direction: "prev" | "next") => {
    setCurrentWeekStart((prev) =>
      addWeeks(prev, direction === "next" ? 1 : -1)
    );
  };

  const handleAddAction = (date: Date) => {
    setSelectedDate(format(date, "yyyy-MM-dd"));
    setActionFormOpen(true);
  };

  const openEstablishment = (id?: string | null) => {
    if (!id) return;
    setSelectedEstablishmentId(id);
    setSheetOpen(true);
  };

  const handleDeleteAction = async (id: string) => {
    await supabase.from("actions").delete().eq("id", id);
    refreshAll(); 
  };

  // === Helpers UI ===

  const getActionIcon = (type: string) => {
    switch (type) {
      case "phoning":
        return <Phone className="h-3.5 w-3.5" />;
      case "mailing":
        return <Mail className="h-3.5 w-3.5" />;
      case "visite":
        return <MapPin className="h-3.5 w-3.5" />;
      case "rdv":
        return <CalendarIcon className="h-3.5 w-3.5" />;
      default:
        return <Bell className="h-3.5 w-3.5" />;
    }
  };

  const getActionColor = (type: string) => {
    switch (type) {
      case "phoning":
        return "bg-blue-100 text-blue-800 border-blue-200";
      case "mailing":
        return "bg-purple-100 text-purple-800 border-purple-200";
      case "visite":
        return "bg-emerald-100 text-emerald-800 border-emerald-200";
      case "rdv":
        return "bg-orange-100 text-orange-800 border-orange-200";
      default:
        return "bg-slate-100 text-slate-800 border-slate-200";
    }
  };

  const getActionLabel = (type: string) => {
    switch (type) {
      case "phoning":
        return "Phoning";
      case "mailing":
        return "Mailing";
      case "visite":
        return "Visite";
      case "rdv":
        return "Rdv";
      default:
        return type;
    }
  };

  const activeSuggestionsCount = suggestions.filter(
    (s: any) => s.statut !== "traite"
  ).length;

  const activeRemindersCount = reminders.length;

  // === Rendu calendrier 2 semaines, Lundi → Vendredi ===

  const renderTwoWeekGrid = () => {
    const week1Days = Array.from({ length: 5 }, (_, i) => addDays(currentWeekStart, i));
    const week2Days = Array.from({ length: 5 }, (_, i) => addDays(currentWeekStart, 7 + i));
    const thisWeek = startOfWeek(new Date(), { weekStartsOn: 1 });
    const isCurrent = isSameDay(currentWeekStart, thisWeek);
    const inPeriod = (filteredActions as any[]).filter((a) => {
      const d = parseISO(a.date_action);
      return d >= currentWeekStart && d < addDays(currentWeekStart, 14);
    });
    const countOf = (t: string) => inPeriod.filter((a) => a.type === t).length;
    const TYPES = ["phoning", "mailing", "visite", "rdv"] as const;

    const renderWeek = (days: Date[]) => {
      const weekActions = (filteredActions as any[]).filter((a) => {
        const d = parseISO(a.date_action);
        return d >= days[0] && d < addDays(days[0], 7);
      });
      return (
        <div className="space-y-2.5">
          <div className="flex items-baseline gap-2 px-1">
            <span className="text-[13px] font-black text-slate-800">Semaine {getISOWeek(days[0])}</span>
            <span className="text-[12px] font-semibold text-slate-400">
              {format(days[0], "d MMM", { locale: fr })} → {format(days[4], "d MMM", { locale: fr })} · {weekActions.length} action{weekActions.length > 1 ? "s" : ""}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {days.map((day) => {
              const dateStr = format(day, "yyyy-MM-dd");
              const dayActions = (filteredActions as any[]).filter((a) => isSameDay(parseISO(a.date_action), day));
              const today = isToday(day);
              const past = !today && day < new Date();
              return (
                <div key={dateStr} className={`group/day flex min-h-[250px] flex-col overflow-hidden rounded-2xl border bg-white transition ${
                  today ? "border-slate-300 shadow-[0_10px_24px_-14px_rgba(15,23,42,0.35)]" : "border-slate-200/80 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"} ${past ? "opacity-[0.88]" : ""}`}>
                  <div className={`flex items-center justify-between gap-2 px-3 py-2.5 ${today ? "bg-[#1F2937] text-white" : "border-b border-slate-100 bg-[#F8FAFC]"}`}>
                    <div className="flex items-center gap-2.5">
                      <span className={`text-[24px] font-black leading-none tracking-[-0.03em] tabular-nums ${today ? "text-white" : "text-slate-800"}`}>{format(day, "d")}</span>
                      <span className="flex flex-col leading-tight">
                        <span className={`text-[10.5px] font-extrabold uppercase tracking-[0.08em] ${today ? "text-white/70" : "text-slate-400"}`}>{format(day, "EEEE", { locale: fr })}</span>
                        <span className={`text-[11.5px] font-semibold ${today ? "text-white" : "text-slate-500"}`}>{today ? "Aujourd’hui" : format(day, "MMMM", { locale: fr })}</span>
                      </span>
                    </div>
                    <button type="button" aria-label={`Ajouter une action le ${format(day, "d MMMM", { locale: fr })}`} title="Ajouter une action"
                      onClick={() => handleAddAction(day)}
                      className={`grid h-8 w-8 place-items-center rounded-lg transition ${today ? "bg-white/15 text-white hover:bg-white/25" : "bg-[#E8EDF2] text-slate-600 hover:bg-slate-200"}`}>
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5 max-h-[240px]">
                    {dayActions.length === 0 ? (
                      <button type="button" onClick={() => handleAddAction(day)}
                        className="flex h-full min-h-[120px] w-full items-center justify-center rounded-xl border border-dashed border-slate-200 text-[11.5px] font-semibold text-slate-300 transition hover:border-slate-300 hover:text-slate-500">
                        Aucune action
                      </button>
                    ) : dayActions.map((action: any) => {
                      const t = TEINTES[ACTION_TONS[action.type] ?? "ardoise"];
                      return (
                        <div key={action.id} className="group relative flex items-center gap-2 overflow-hidden rounded-xl border border-slate-100 bg-white py-1.5 pl-3 pr-1.5 transition hover:border-slate-200 hover:shadow-[0_6px_14px_-10px_rgba(15,23,42,0.3)]">
                          <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ background: t.texte }} />
                          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md" style={{ background: t.fond, color: t.texte }} title={getActionLabel(action.type)}>
                            {getActionIcon(action.type)}
                          </span>
                          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => openEstablishment(action.etablissement_id)}>
                            <span className="block truncate text-[12.5px] font-bold text-slate-800">{action.etablissement?.nom || "Établissement"}</span>
                            <span className="block text-[10.5px] font-extrabold uppercase tracking-[0.06em]" style={{ color: t.texte }}>{getActionLabel(action.type)}</span>
                          </button>
                          <button type="button" aria-label="Supprimer l’action" title="Supprimer"
                            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-slate-300 opacity-0 transition hover:bg-red-50 hover:text-red-600 group-hover:opacity-100 focus:opacity-100"
                            onClick={(e) => { e.stopPropagation(); handleDeleteAction(action.id); }}>
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    };

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-4 rounded-2xl border border-slate-200/80 bg-white px-5 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <PeriodNav
            label={`Semaines ${getISOWeek(week1Days[0])} – ${getISOWeek(week2Days[0])}`}
            detail={`${format(week1Days[0], "d MMM", { locale: fr })} → ${format(week2Days[4], "d MMM yyyy", { locale: fr })}`}
            onPrevious={() => navigateWeek("prev")} onNext={() => navigateWeek("next")}
            onToday={() => setCurrentWeekStart(startOfWeek(new Date(), { weekStartsOn: 1 }))} isCurrent={isCurrent}
            previousLabel="Semaine précédente" nextLabel="Semaine suivante" />
          <div className="hidden h-10 w-px bg-slate-200 md:block" />
          <div className="flex flex-1 flex-wrap items-center gap-x-6 gap-y-3">
            {TYPES.map((t) => <StatTile key={t} icon={getActionIcon(t)} value={countOf(t)} label={getActionLabel(t)} tone={ACTION_TONS[t]} />)}
          </div>
          <div className="hidden h-10 w-px bg-slate-200 lg:block" />
          <div role="group" aria-label="Types d’actions affichés" className="inline-flex flex-wrap gap-1 rounded-[11px] bg-[#E8EDF2] p-1">
            {TYPES.map((t) => {
              const active = typeFilter.includes(t);
              const teinte = TEINTES[ACTION_TONS[t]];
              return (
                <button key={t} type="button" aria-pressed={active} onClick={() => toggleType(t)}
                  style={active ? { color: teinte.texte } : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-extrabold transition ${active ? "bg-white shadow-sm" : "text-slate-400 line-through decoration-1 hover:text-slate-700"}`}>
                  {getActionIcon(t)}{getActionLabel(t)}
                </button>
              );
            })}
          </div>
        </div>
        {renderWeek(week1Days)}
        {renderWeek(week2Days)}
      </div>
    );
  };

  // === Rendu rappels ===

  const renderRemindersList = () => {
    if (reminders.length === 0) return <EmptyState icon={<Bell />} text="Aucun rappel pour le moment" />;
    return (
      <div className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
        {reminders.map((r: any) => {
          const baseDate = r.relance_date || r.date_action;
          const date = baseDate ? new Date(baseDate) : null;
          const t = TEINTES[ACTION_TONS[r.type] ?? "ardoise"];
          return (
            <button type="button" key={r.id} onClick={() => openEstablishment(r.etablissement_id)}
              className="flex w-full items-start gap-3 rounded-xl border border-slate-100 bg-white p-3 text-left transition hover:border-slate-200 hover:shadow-[0_6px_16px_-10px_rgba(15,23,42,0.25)]">
              <span className="flex w-12 shrink-0 flex-col items-center rounded-lg bg-[#FDF0E1] py-1 text-[#B4641A]">
                <span className="text-[16px] font-black leading-none tabular-nums">{date ? format(date, "dd") : "–"}</span>
                <span className="mt-0.5 text-[9.5px] font-extrabold uppercase">{date ? format(date, "MMM yy", { locale: fr }).replace(".", "") : ""}</span>
              </span>
              <span className="min-w-0 flex-1 space-y-1">
                <span className="block truncate text-[13.5px] font-bold text-slate-800">{r.etablissement?.nom || "Établissement"}</span>
                <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ background: t.fond, color: t.texte }}>
                  {getActionIcon(r.type)}Rappel · {getActionLabel(r.type)}
                </span>
                {r.commentaire && <span className="block text-[12px] leading-snug text-slate-500 line-clamp-2">{r.commentaire}</span>}
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-6">
      <PageHeader icon={<Target />} title="Prospection" subtitle="Préparez et visualisez vos actions de prospection sur deux semaines" />

      <Tabs value={tab} onValueChange={(v) => setTab(v as "calendar" | "suggestions" | "reminders" | "conventions")} className="w-full space-y-4">
        <TabsList>
          <TabsTrigger value="calendar">Calendrier</TabsTrigger>
          <TabsTrigger value="suggestions" className="gap-2">
            Suggestions
            {activeSuggestionsCount > 0 && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#F0A24B] px-1.5 text-[11px] font-extrabold text-white">{activeSuggestionsCount}</span>}
          </TabsTrigger>
          <TabsTrigger value="reminders" className="gap-2">
            Rappels
            {activeRemindersCount > 0 && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#F0A24B] px-1.5 text-[11px] font-extrabold text-white">{activeRemindersCount}</span>}
          </TabsTrigger>
          <TabsTrigger value="conventions" className="gap-2">
            Conventions
            {conventionsARelancer > 0 && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#F0A24B] px-1.5 text-[11px] font-extrabold text-white">{conventionsARelancer}</span>}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="calendar" className="mt-0">{renderTwoWeekGrid()}</TabsContent>

        <TabsContent value="suggestions" className="mt-0">
          <SectionPanel icon={<Lightbulb />} title="Suggestions de prospection" subtitle="Pistes partagées par l’équipe"
            actions={<>{activeSuggestionsCount > 0 ? <CountPill dark>{activeSuggestionsCount}</CountPill> : null}<SuggestionForm onSuccess={refreshAll} /></>}>
            {suggestions.length === 0 ? <EmptyState icon={<Lightbulb />} text="Aucune suggestion pour le moment" /> : (
              <div className="grid max-h-[640px] gap-3 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-3">
                {suggestions.map((s: any) => <SuggestionCard key={s.id} suggestion={s} onUpdate={refreshAll} />)}
              </div>
            )}
          </SectionPanel>
        </TabsContent>

        <TabsContent value="reminders" className="mt-0">
          <SectionPanel icon={<Bell />} title="Rappels à traiter" subtitle="Relances programmées sur vos établissements"
            actions={activeRemindersCount > 0 ? <CountPill dark>{activeRemindersCount}</CountPill> : undefined}>
            {renderRemindersList()}
          </SectionPanel>
        </TabsContent>

        <TabsContent value="conventions" className="mt-0">
          <SectionPanel icon={<FileSignature />} title="Suivi des conventions" subtitle="Envoyées, signées et à relancer"
            actions={conventionsVisibles.length > 0 ? <CountPill dark>{conventionsVisibles.length}</CountPill> : undefined}>
            <ConventionsListe items={conventionsVisibles} loading={conventions.loading} error={conventions.error} onRetry={conventions.recharger} onOpen={openEstablishment} />
          </SectionPanel>
        </TabsContent>
      </Tabs>

      {/* Popup création d’action */}
      <ActionForm
        open={actionFormOpen}
        onOpenChange={setActionFormOpen}
        establishmentId={undefined}
        onSuccess={refreshAll}
        prefilledDate={selectedDate}
      />

      {/* Overlay + fiche établissement (Prospection seulement) */}
      {sheetOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/30"
            onClick={() => setSheetOpen(false)}
          />
          <EstablishmentSheet
            establishmentId={selectedEstablishmentId}
            open={sheetOpen}
            onClose={() => setSheetOpen(false)}
            onUpdate={refreshAll}
          />
        </>
      )}
    </div>
  );
};

export default Prospection;