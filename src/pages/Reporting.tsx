import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { BarChart3, Bell, Calendar, Target, TrendingUp } from "lucide-react";
import { FilterBar, KpiCard, PageHeader, type Ton } from "@/components/premium";
import type { Perimetre } from "@/lib/perimetre";
import { loadCommercialMonthFacts, type CommercialMonthFacts } from "@/lib/current-month-facts";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useUserView } from "@/contexts/UserViewContext";
import { FinancialReportingSection, MONTHS, type FinancialTab } from "@/components/reporting/FinancialReportingSection";
import { ClientPerformanceManager } from "@/components/admin/ClientPerformanceManager";

const tabs: { value: FinancialTab; label: string }[] = [
  { value: "summary", label: "Synthèse" },
  { value: "forecast", label: "Prévisionnel" },
  { value: "actual", label: "Réalisé" },
  { value: "activity", label: "Activité" },
  { value: "commissions", label: "Primes" },
];

const selectStyle = "h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300";
const labelStyle = "text-[10.5px] font-extrabold uppercase tracking-[0.08em] text-slate-400";
const ActivityDetails = lazy(() => import("@/components/reporting/ActivityDetails"));

export default function Reporting() {
  const { currentRole, currentUserId, selectedUserId, setSelectedUserId, users, loadingUserView } = useUserView();
  const [tab, setTab] = useState<FinancialTab>("summary");
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState("");
  const [revision, setRevision] = useState(0);
  const [detailOpen, setDetailOpen] = useState(false);
  const [vueAgence, setVueAgence] = useState(true);
  const isAdmin = currentRole === "admin";
  const detailUser = isAdmin ? selectedUserId !== "tous" : currentUserId;
  const periodCode = month && Number.isInteger(year) && year >= 2020 && year <= 2100 ? `${year}-${month}` : "";

  const commercialId = isAdmin ? (selectedUserId !== "tous" ? selectedUserId : null) : currentUserId;
  const perimetre = useMemo<Perimetre>(() => commercialId ? { type: "commercial", userId: commercialId } : vueAgence ? { type: "agence" } : { type: "commerciaux" }, [commercialId, vueAgence]);
  const valeurSelection = selectedUserId !== "tous" ? selectedUserId : vueAgence ? "agence" : "tous";
  const choisirPerimetre = (valeur: string) => {
    setVueAgence(valeur === "agence");
    setSelectedUserId(valeur === "agence" ? "tous" : valeur);
  };

  if (loadingUserView || !selectedUserId) return <p role="status" className="text-sm font-semibold text-slate-500">Chargement du pilotage…</p>;

  return (
    <main aria-label="Pilotage commercial" className="mx-auto w-full max-w-[1600px] min-w-0 space-y-6">
      <PageHeader icon={<BarChart3 />} title="Pilotage commercial" subtitle={isAdmin ? "Résultats, objectifs et primes de l’équipe commerciale" : "Vos résultats, vos objectifs et vos primes"} />

      <CurrentMonthBlock perimetre={perimetre} />

      <Tabs value={tab} onValueChange={(value) => setTab(value as FinancialTab)}>
        <TabsList aria-label="Rubriques du pilotage" className="flex-wrap justify-start">
          {tabs.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
        </TabsList>
        <FilterBar className="my-4">
          {isAdmin && <div className="w-full max-w-56 space-y-1">
            <Label htmlFor="reporting-commercial" className={labelStyle}>Périmètre</Label>
            <select id="reporting-commercial" className={selectStyle} value={valeurSelection} onChange={(event) => choisirPerimetre(event.target.value)}>
              <option value="agence">Agence · toute l’activité</option>
              <option value="tous">Tous les commerciaux</option>
              {users.map((user) => <option value={user.id} key={user.id}>{user.label}</option>)}
            </select>
          </div>}
          <div className="w-24 space-y-1">
            <Label htmlFor="reporting-year" className={labelStyle}>Année</Label>
            <Input id="reporting-year" className="h-9 rounded-lg border-slate-200 text-[13px] font-semibold" type="number" min={2020} max={2100}
              value={year || ""} onChange={(event) => setYear(Number(event.target.value))} />
          </div>
          <div className="w-40 max-w-full space-y-1">
            <Label htmlFor="reporting-month" className={labelStyle}>Période</Label>
            <select id="reporting-month" className={selectStyle} value={month} onChange={(event) => setMonth(event.target.value)}>
              <option value="">Année entière</option>
              {MONTHS.map((label, index) => {
                const value = String(index + 1).padStart(2, "0");
                return <option key={value} value={value}>{label}</option>;
              })}
            </select>
          </div>
        </FilterBar>

        <TabsContent value={tab} className="space-y-5">
          <FinancialReportingSection year={year} month={month} tab={tab} revision={revision} perimetre={perimetre} />
          {tab === "activity" && <details className="rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]" open={detailOpen}
            onToggle={(event) => setDetailOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer text-[13.5px] font-black text-slate-800">Détail récent du portefeuille et de l’activité</summary>
            {detailOpen && <div className="mt-4"><Suspense fallback={<p role="status">Chargement du détail…</p>}><ActivityDetails /></Suspense></div>}
          </details>}
          {(tab === "forecast" || tab === "actual") && (
            periodCode && detailUser
              ? <ClientPerformanceManager key={`${tab}-${selectedUserId}-${periodCode}`} periodCode={periodCode} mode={tab}
                  onSaved={() => setRevision((value) => value + 1)} />
              : <p className="rounded-2xl border border-dashed border-slate-300 bg-white/60 px-4 py-3 text-[13px] font-semibold text-slate-500">Sélectionnez un mois{isAdmin ? " et un commercial" : ""} pour ouvrir le détail par client.</p>
          )}
        </TabsContent>
      </Tabs>
    </main>
  );
}

function CurrentMonthBlock({ perimetre }: { perimetre: Perimetre }) {
  const cle = perimetre.type === "commercial" ? perimetre.userId : perimetre.type;
  const [facts, setFacts] = useState<CommercialMonthFacts | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setFacts(null);
    setFailed(false);
    void loadCommercialMonthFacts(perimetre).then((next) => {
      if (!cancelled) setFacts(next);
    }).catch((error) => {
      console.error("Impossible de charger le mois en cours", error);
      if (!cancelled) setFailed(true);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cle]);
  const monthLabel = new Date().toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const actions = !facts ? "…" : facts.actionsDone === "error" || !facts.actionsReady
    ? "Indisponible"
    : facts.actionTarget === null ? "Pas d'objectif" : `${facts.actionsDone} / ${facts.actionTarget}`;
  const cards: { label: string; value: string; note: string; icon: JSX.Element; tone: Ton }[] = [
    { label: "Objectif CA", value: facts?.objective ?? "…", note: "objectif du mois", icon: <Target />, tone: "ardoise" },
    { label: "CA planning", value: facts?.planning ?? "…", note: "estimation issue du planning", icon: <Calendar />, tone: "orange" },
    { label: "Réel ERP", value: facts ? (facts.closed ? facts.actual : "Non clôturé") : "…", note: facts && !facts.closed ? "connu après clôture du mois" : "mois clôturé", icon: <TrendingUp />, tone: "vert" },
    { label: "Actions réalisées", value: failed ? "Indisponible" : actions, note: "réalisées / objectif du mois", icon: <Bell />, tone: "bleu" },
  ];
  return (
    <section className="space-y-3" aria-label="Mois en cours">
      <h2 className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-slate-400">Mois en cours · <span className="capitalize">{monthLabel}</span>{perimetre.type === "agence" ? " · Agence, toute l’activité" : perimetre.type === "commerciaux" ? " · Tous les commerciaux" : ""}</h2>
      {failed && <p role="alert" className="text-sm text-slate-600">Impossible de charger le mois en cours.</p>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((item) => <KpiCard key={item.label} label={item.label} value={item.value} sublabel={item.note} icon={item.icon} tone={item.tone} />)}
      </div>
    </section>
  );
}
