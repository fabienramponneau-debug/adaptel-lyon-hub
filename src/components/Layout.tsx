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

interface LayoutProps {
  children: ReactNode;
}

const navItems = [
  { label: "Tableau de bord", path: "/" },
  { label: "Portefeuille", path: "/etablissements" },
  { label: "Carte", path: "/map" },      
  { label: "Prospection", path: "/prospection" },
  { label: "Reporting", path: "/reporting" },
  { label: "Notes de frais", path: "/notes-de-frais" },
  { label: "Paramétrage", path: "/parametrage" },
];

export const Layout = ({ children }: LayoutProps) => {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const {
    currentUserId,
    currentRole,
    profile, // Utilisé pour afficher le nom/prénom
    loadingUserView,
    selectedUserId,
    setSelectedUserId,
    users,
  } = useUserView();

  useEffect(() => {
    if (!loadingUserView && !currentUserId) navigate("/auth");
  }, [loadingUserView, currentUserId, navigate]);

  if (loadingUserView || !currentUserId) return null;

  // Logique pour afficher le nom et l'initiale du profil
  const displayName =
    profile
      ? `${profile.prenom ?? ""} ${profile.nom ?? ""}`.trim() ||
        "Utilisateur"
      : "Utilisateur";

  const initial =
    displayName.charAt(0)?.toUpperCase() ??
    profile?.email?.charAt(0)?.toUpperCase() ??
    "U";

  // FIX Déconnexion : Redirection forcée vers /auth après la déconnexion
  const handleLogout = async () => {
    await supabase.auth.signOut();
    window.location.href = "/auth";
  };

  const renderAdminUserSelector = () => {
    if (currentRole !== "admin" || pathname === "/reporting") return null;

    return (
      <div className="flex items-center gap-2 lg:mr-4 lg:border-r lg:pr-4">
        <span className="text-[11px] font-extrabold uppercase tracking-[0.08em] text-slate-400">Vue</span>
        <select
          aria-label="Périmètre commercial"
          className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] focus:outline-none focus:ring-2 focus:ring-slate-300"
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

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F9FC]">
      {/* Header FIXÉ : utilise 'fixed' et z-50 pour rester visible */}
      <header className="fixed top-0 left-0 right-0 z-50 h-16 border-b border-slate-200/80 bg-white/90 backdrop-blur-md shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="w-full h-full px-6 lg:px-8 flex items-center justify-between">

          {/* Logo */}
          <Link to="/" className="flex items-center gap-3">
            <img src="/logo-adaptel.png" alt="ADAPTEL" className="h-9 w-auto" />
            <span className="flex flex-col leading-none">
              <span className="text-[15px] font-black tracking-tight text-slate-800">ADAPTEL LYON</span>
              <span className="mt-1 text-[10.5px] font-extrabold uppercase tracking-[0.14em] text-[#840404]">CRM</span>
            </span>
          </Link>

          {/* Navigation centrale allégée */}
          <nav aria-label="Navigation principale" className="hidden lg:flex items-center gap-1 rounded-xl bg-[#E8EDF2] p-1">
            {navItems.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                end={item.path === "/"}
                className={cn(
                  "whitespace-nowrap rounded-lg px-3.5 py-1.5 text-[13px] font-bold text-slate-600 transition-colors hover:bg-white/70 hover:text-slate-900"
                )}
                activeClassName="!bg-[#840404] !text-white shadow-sm"
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          {/* Section droite */}
          <div className="flex items-center gap-3">
            {renderAdminUserSelector()}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="flex items-center gap-2 rounded-lg p-1.5 hover:bg-slate-100">
                  
                  {/* AFFICHAGE NOM/PRENOM DE L'UTILISATEUR CONNECTÉ */}
                  <span className="hidden sm:inline text-[13px] font-bold text-slate-700">
                    {displayName}
                  </span>

                  <Avatar className="h-8 w-8">
                    <AvatarFallback className="bg-[#840404] text-[13px] font-extrabold text-white">
                      {initial}
                    </AvatarFallback>
                  </Avatar>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-56 rounded-xl shadow-lg"
              >
                {navItems.map((item) => (
                  <DropdownMenuItem key={item.path} asChild className="lg:hidden">
                    <Link to={item.path}>{item.label}</Link>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem
                  className="cursor-pointer text-red-600"
                  onClick={handleLogout}
                >
                  Déconnexion
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

        </div>
      </header>
      
      {/* COMPENSATION : Espace vide pour décaler le contenu de la hauteur du header fixe (h-16) */}
      <div className="h-16 w-full" />

      {/* Contenu */}
      <main className="flex-1 w-full px-6 lg:px-8 py-7">{children}</main>
    </div>
  );
};
