import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Building2, Users, UserMinus } from "lucide-react";

interface DashboardStatsProps {
  prospects: number;
  clients: number;
  anciensClients: number;
}

export const DashboardStats = ({ prospects, clients, anciensClients }: DashboardStatsProps) => {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <Card className="border border-slate-200 bg-white shadow-none">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-sm font-medium text-slate-500">Prospects suivis</CardTitle>
          <Building2 className="h-4 w-4 text-slate-400" />
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold tabular-nums text-slate-900">{prospects}</div>
          <p className="text-xs text-muted-foreground">prospects actifs du portefeuille</p>
        </CardContent>
      </Card>

      <Card className="border border-slate-200 bg-white shadow-none">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-sm font-medium text-slate-500">Clients déclenchés</CardTitle>
          <Users className="h-4 w-4 text-slate-400" />
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold tabular-nums text-slate-900">{clients}</div>
          <p className="text-xs text-muted-foreground">clients réellement apportés</p>
        </CardContent>
      </Card>

      <Card className="border border-slate-200 bg-white shadow-none">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-sm font-medium text-slate-500">Anciens clients</CardTitle>
          <UserMinus className="h-4 w-4 text-slate-400" />
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold tabular-nums text-slate-900">{anciensClients}</div>
          <p className="text-xs text-muted-foreground">potentiel de réactivation</p>
        </CardContent>
      </Card>
    </div>
  );
};
