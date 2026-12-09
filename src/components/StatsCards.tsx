// components/StatsCards.tsx
import { Bell } from "lucide-react";

interface StatsCardsProps {
  establishments: { statut: string; actif: boolean }[];
}

const StatsCards = ({ establishments = [] }: StatsCardsProps) => {
  const notificationData = {
    rappels: 3,
    actions: 5,
    suggestions: 2
  };

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
      <div className="rounded-md border border-slate-200 bg-white p-4">
        <div className="text-2xl font-semibold tabular-nums text-slate-900">{establishments.length}</div>
        <div className="text-sm font-medium text-slate-500">Total établissements</div>
      </div>
      <div className="rounded-md border border-slate-200 bg-white p-4">
        <div className="text-2xl font-semibold tabular-nums text-slate-900">
          {establishments.filter(e => e.statut === 'prospect').length}
        </div>
        <div className="text-sm font-medium text-slate-500">Prospects</div>
      </div>
      <div className="rounded-md border border-slate-200 bg-white p-4">
        <div className="text-2xl font-semibold tabular-nums text-slate-900">
          {establishments.filter(e => e.statut === 'client' && e.actif).length}
        </div>
        <div className="text-sm font-medium text-slate-500">Clients actifs</div>
      </div>
      <div className="rounded-md border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-2xl font-semibold tabular-nums text-slate-900">
              {notificationData.rappels + notificationData.actions + notificationData.suggestions}
            </div>
            <div className="text-sm font-medium text-slate-500">Alertes</div>
          </div>
          <Bell className="h-5 w-5 text-slate-400" />
        </div>
        <div className="mt-2 text-xs text-slate-500">
          {notificationData.rappels} rappels • {notificationData.actions} actions • {notificationData.suggestions} prospects
        </div>
      </div>
    </div>
  );
};

export default StatsCards;
