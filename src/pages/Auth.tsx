import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { Building2 } from "lucide-react";

const Auth = () => {
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [ticketError, setTicketError] = useState<string | null>(null);
  const redeemStarted = useRef(false);

  useEffect(() => {
    const ticket = new URLSearchParams(window.location.hash.slice(1)).get("crm_ticket");
    if (ticket === null || redeemStarted.current) return;
    redeemStarted.current = true;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    if (!/^[a-f0-9]{64}$/.test(ticket)) {
      setTicketError("Ce lien est invalide, expiré ou déjà utilisé. Rouvrez le CRM depuis l’App Agence.");
      return;
    }
    setLoading(true);
    const redeem = async () => {
      try {
        const { data, error } = await supabase.functions.invoke<{
          access_token: string; refresh_token: string;
        }>("redeem_crm_login_ticket", { body: { ticket } });
        if (error?.context instanceof Response && error.context.status === 403) {
          setTicketError("Ce lien est invalide, expiré ou déjà utilisé. Rouvrez le CRM depuis l’App Agence.");
          return;
        }
        if (error || !data?.access_token || !data.refresh_token) throw new Error();
        const { error: sessionError } = await supabase.auth.setSession(data);
        if (sessionError) throw new Error();
        window.location.replace("/");
      } catch {
        setTicketError("La connexion depuis l’App Agence est indisponible. Réessayez ou utilisez le formulaire ci-dessous.");
      } finally {
        setLoading(false);
      }
    };
    void redeem();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (error) throw error;

      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("actif")
        .eq("id", data.user.id)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!profile?.actif) {
        await supabase.auth.signOut();
        throw new Error("Ce compte est inactif. Contactez l’administrateur.");
      }

      toast.success("Connexion réussie");
      window.location.href = "/";
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Une erreur est survenue");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1 text-center">
          <div className="flex justify-center mb-4">
            <div className="flex items-center gap-2">
              <Building2 className="h-8 w-8 text-primary" />
              <span className="text-2xl font-bold text-primary">ADAPTEL</span>
            </div>
          </div>
          <CardTitle className="text-2xl">Connexion</CardTitle>
          <CardDescription>
            Accédez à votre espace de gestion commerciale
          </CardDescription>
        </CardHeader>
        <CardContent>
          {ticketError && (
            <div role="alert" className="mb-4 space-y-2 text-sm text-destructive">
              <p>{ticketError}</p>
              <a className="block underline" href="#crm-password-login">Se connecter par mot de passe</a>
              <a className="underline" href="https://adaptel-app-simple.vercel.app/">Retour à l’App Agence</a>
            </div>
          )}
          <form id="crm-password-login" onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="prenom.nom@adaptel.fr"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Mot de passe</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                placeholder="••••••••"
              />
            </div>
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? "Connexion..." : "Connexion"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
};

export default Auth;
