import { lazy, Suspense, useState } from "react";
import { BarChart3 } from "lucide-react";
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

const selectStyle = "h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";
const ActivityDetails = lazy(() => import("@/components/reporting/ActivityDetails"));

export default function Reporting() {
  const { currentRole, currentUserId, selectedUserId, setSelectedUserId, users, loadingUserView } = useUserView();
  const [tab, setTab] = useState<FinancialTab>("summary");
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState("");
  const [revision, setRevision] = useState(0);
  const [detailOpen, setDetailOpen] = useState(false);
  const isAdmin = currentRole === "admin";
  const detailUser = isAdmin ? selectedUserId !== "tous" : currentUserId;
  const periodCode = month && Number.isInteger(year) && year >= 2020 && year <= 2100 ? `${year}-${month}` : "";

  if (loadingUserView || !selectedUserId) return <p role="status" className="text-sm text-slate-600">Chargement du pilotage…</p>;

  return (
    <main aria-label="Pilotage commercial" className="mx-auto max-w-[1320px] min-w-0 space-y-5">
      <header className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-slate-800 text-white"><BarChart3 aria-hidden className="size-5" /></span>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-950">Pilotage commercial</h1>
          <p className="text-sm text-slate-600">{isAdmin ? "Consultation des résultats et des objectifs" : "Vos résultats et vos objectifs"}</p>
        </div>
      </header>

      <Tabs value={tab} onValueChange={(value) => setTab(value as FinancialTab)}>
        <TabsList aria-label="Rubriques du pilotage" className="h-auto w-full flex-wrap justify-start gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 sm:w-auto">
          {tabs.map(({ value, label }) => <TabsTrigger key={value} value={value}
            className="rounded-lg px-3 py-1.5 data-[state=active]:bg-slate-800 data-[state=active]:text-white">{label}</TabsTrigger>)}
        </TabsList>
        <div className="my-4 flex flex-wrap items-end gap-x-3 gap-y-2 rounded-xl border border-slate-200 bg-white p-3">
          {isAdmin && <div className="w-full max-w-56 space-y-1">
            <Label htmlFor="reporting-commercial">Commercial</Label>
            <select id="reporting-commercial" className={selectStyle} value={selectedUserId} onChange={(event) => setSelectedUserId(event.target.value)}>
              <option value="tous">Tous les commerciaux</option>
              {users.map((user) => <option value={user.id} key={user.id}>{user.label}</option>)}
            </select>
          </div>}
          <div className="w-24 space-y-1">
            <Label htmlFor="reporting-year">Année</Label>
            <Input id="reporting-year" className="h-9 rounded-lg border-slate-300" type="number" min={2020} max={2100}
              value={year || ""} onChange={(event) => setYear(Number(event.target.value))} />
          </div>
          <div className="w-40 max-w-full space-y-1">
            <Label htmlFor="reporting-month">Période</Label>
            <select id="reporting-month" className={selectStyle} value={month} onChange={(event) => setMonth(event.target.value)}>
              <option value="">Année entière</option>
              {MONTHS.map((label, index) => {
                const value = String(index + 1).padStart(2, "0");
                return <option key={value} value={value}>{label}</option>;
              })}
            </select>
          </div>
        </div>

        <TabsContent value={tab} className="space-y-5">
          <FinancialReportingSection year={year} month={month} tab={tab} revision={revision} />
          {tab === "activity" && <details className="rounded-xl border bg-white p-3" open={detailOpen}
            onToggle={(event) => setDetailOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer text-sm font-medium">Détail récent du portefeuille et de l’activité</summary>
            {detailOpen && <div className="mt-4"><Suspense fallback={<p role="status">Chargement du détail…</p>}><ActivityDetails /></Suspense></div>}
          </details>}
          {(tab === "forecast" || tab === "actual") && (
            periodCode && detailUser
              ? <ClientPerformanceManager key={`${tab}-${selectedUserId}-${periodCode}`} periodCode={periodCode} mode={tab}
                  onSaved={() => setRevision((value) => value + 1)} />
              : <p className="text-sm text-slate-600">Sélectionnez un mois{isAdmin ? " et un commercial" : ""} pour ouvrir le détail par client.</p>
          )}
        </TabsContent>
      </Tabs>
    </main>
  );
}
