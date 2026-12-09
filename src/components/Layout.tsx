import { useEffect, ReactNode } from "react";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { useUserView } from "@/contexts/UserViewContext";
import { NavLink } from "@/components/NavLink";
import { cn } from "@/lib/utils";
import {
  BarChart3,
  Building2,
  Calendar,
  LayoutDashboard,
  LogOut,
  Map,
  Receipt,
  Settings,
} from "lucide-react";

interface LayoutProps {
  children: ReactNode;
}

const navItems = [
  { label: "Dashboard", path: "/", icon: LayoutDashboard },
  { label: "Portefeuille", path: "/etablissements", icon: Building2 },
  { label: "Carte", path: "/map", icon: Map },
  { label: "Prospection", path: "/prospection", icon: Calendar },
  { label: "Reporting", path: "/reporting", icon: BarChart3 },
  { label: "Notes de frais", path: "/notes-de-frais", icon: Receipt },
  { label: "Paramétrage", path: "/parametrage", icon: Settings },
];

const linkClass =
  "flex items-center gap-3 rounded-md px-3 py-2 text-sm text-slate-600 hover:bg-slate-50";
const activeLinkClass =
  "font-medium text-[#840404] shadow-[inset_2px_0_0_0_#840404]";

export const Layout = ({ children }: LayoutProps) => {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const {
    currentUserId,
    currentRole,
    profile,
    loadingUserView,
    selectedUserId,
    setSelectedUserId,
    users,
  } = useUserView();

  useEffect(() => {
    if (!loadingUserView && !currentUserId) navigate("/auth");
  }, [loadingUserView, currentUserId, navigate]);

  if (loadingUserView || !currentUserId) return null;

  const displayName =
    profile
      ? `${profile.prenom ?? ""} ${profile.nom ?? ""}`.trim() || "Utilisateur"
      : "Utilisateur";

  const initial =
    displayName.charAt(0)?.toUpperCase() ??
    profile?.email?.charAt(0)?.toUpperCase() ??
    "U";

  const handleLogout = async () => {
    await supabase.auth.signOut();
    window.location.href = "/auth";
  };

  const renderAdminUserSelector = () => {
    if (currentRole !== "admin" || pathname === "/reporting") return null;

    return (
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-slate-500">Vue</span>
        <select
          aria-label="Périmètre commercial"
          className="h-9 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-800"
          value={selectedUserId || "tous"}
          onChange={(e) => setSelectedUserId(e.target.value)}
        >
          <option value="tous">Tous les commerciaux</option>
          {users
            .filter((u) => u.id !== "tous")
            .map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
        </select>
      </div>
    );
  };

  const navigation = (compact = false) =>
    navItems.map((item) => (
      <NavLink
        key={item.path}
        to={item.path}
        end={item.path === "/"}
        className={cn(linkClass, compact && "px-2 py-1.5")}
        activeClassName={activeLinkClass}
      >
        <item.icon className="h-4 w-4 shrink-0 text-slate-400" />
        <span>{item.label}</span>
      </NavLink>
    ));

  return (
    <div className="min-h-screen bg-[#F7F9FC]">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-slate-200 bg-white lg:flex">
        <Link to="/" className="flex items-center gap-2.5 px-5 py-5">
          <span className="grid h-8 w-8 place-items-center rounded-md border border-slate-200 text-sm font-semibold text-slate-900">
            A
          </span>
          <span className="text-sm font-semibold tracking-tight text-slate-900">ADAPTEL CRM</span>
        </Link>
        <nav className="flex flex-1 flex-col gap-0.5 px-3">{navigation()}</nav>
        <div className="border-t border-slate-200 p-3">
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"
            onClick={handleLogout}
          >
            <LogOut className="h-4 w-4 text-slate-400" />
            Déconnexion
          </button>
        </div>
      </aside>

      <div className="lg:pl-60">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 lg:justify-end lg:px-8">
          <Link to="/" className="text-sm font-semibold text-slate-900 lg:hidden">
            ADAPTEL CRM
          </Link>
          <div className="flex items-center gap-3">
            {renderAdminUserSelector()}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="flex items-center gap-2 rounded-md p-1.5 hover:bg-slate-50">
                  <span className="hidden text-sm font-medium text-slate-800 sm:inline">
                    {displayName}
                  </span>
                  <Avatar className="h-8 w-8">
                    <AvatarFallback className="bg-slate-100 text-sm text-slate-700">
                      {initial}
                    </AvatarFallback>
                  </Avatar>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {navItems.map((item) => (
                  <DropdownMenuItem key={item.path} asChild className="lg:hidden">
                    <Link to={item.path}>{item.label}</Link>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem className="cursor-pointer" onClick={handleLogout}>
                  Déconnexion
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <main className="px-4 py-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
};
