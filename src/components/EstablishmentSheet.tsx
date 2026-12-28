// src/components/EstablishmentSheet.tsx
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  ReactNode,
} from "react";
import { useNavigate } from "react-router-dom";
import { useCrmDialog } from "@/hooks/useCrmDialog";
import { readEdgeFailure, type ConflictingEstablishment } from "@/lib/edge-failure";
import { supabase } from "@/integrations/supabase/client";
import { useUserView } from "@/contexts/UserViewContext";
import { EstablishmentHeader } from "./EstablishmentHeader";
import EstablishmentContacts from "./EstablishmentContacts";
import { ConventionsFiche } from "./ConventionsSuivi";
import { EstablishmentTimeline } from "./EstablishmentTimeline";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Building2,
  Target,
  TrendingUp,
  Handshake,
  XCircle,
  ArrowDownRight,
  ArrowRight,
  CheckCircle,
  Link2,
  Search,
} from "lucide-react";
import {
  searchCitySuggestions,
  CitySuggestion,
  geocodeAddress,
} from "@/utils/geoApi";

interface Props {
  establishmentId: string | null;
  open: boolean;
  onClose: () => void;
  onUpdate: () => void;
}

type QuickActionType = "phoning" | "mailing" | "visite" | "rdv";

interface PotentialOption {
  value: string;
  label: string;
  icon: ReactNode;
  colorClass: string;
}

const POTENTIAL_OPTIONS: PotentialOption[] = [
  {
    value: "nul",
    label: "Aucun",
    icon: <XCircle className="h-4 w-4 text-slate-500" />,
    colorClass: "bg-slate-100 text-slate-700 border-slate-300",
  },
  {
    value: "possible",
    label: "Faible",
    icon: <ArrowDownRight className="h-4 w-4 text-yellow-600" />,
    colorClass: "bg-yellow-100 text-yellow-800 border-yellow-300",
  },
  {
    value: "interessé",
    label: "Moyen",
    icon: <ArrowRight className="h-4 w-4 text-sky-600" />,
    colorClass: "bg-sky-100 text-sky-800 border-sky-300",
  },
  {
    value: "fort",
    label: "Fort",
    icon: <CheckCircle className="h-4 w-4 text-green-600" />,
    colorClass: "bg-green-100 text-green-800 border-green-300",
  },
];

// Normalisation pour comparer les noms / villes (doublons)
const normalizeText = (str: string | null | undefined) =>
  (str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// Format date/heure FR pour les infos "Créé / Modifié"
const formatDateTime = (value?: string | null) => {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;

  return d.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

// Format date YYYY-MM-DD
const formatDateToISO = (date: Date): string => {
  return date.toISOString().split("T")[0];
};

export const EstablishmentSheet = ({
  establishmentId,
  open,
  onClose,
  onUpdate,
}: Props) => {
  const navigate = useNavigate();
  const { ask, dialog, isOpen: hasConfirmation } = useCrmDialog();
  const creating = useRef(false);
  const { currentRole, currentUserId } = useUserView();
  const isAdmin = currentRole === "admin";
  const [model, setModel] = useState<any>(null);
  const [contacts, setContacts] = useState<any[]>([]);
  const [actions, setActions] = useState<any[]>([]);
  const [params, setParams] = useState<any[]>([]);
  const [commercials, setCommercials] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<"idle" | "saving">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conversion, setConversion] = useState<"historique" | "apporte" | null>(null);
  const [conversionEvidence, setConversionEvidence] = useState("");
  const [converting, setConverting] = useState(false);
  const [conversionError, setConversionError] = useState<string | null>(null);
  const canEdit = !model?.id || isAdmin || (!!currentUserId && (!model.commercial_id || model.commercial_id === currentUserId));
  const [agencySearch, setAgencySearch] = useState("");
  const [agencyMatches, setAgencyMatches] = useState<any[]>([]);
  const [agencySearching, setAgencySearching] = useState(false);
  const [agencyLinkingId, setAgencyLinkingId] = useState<string | null>(null);
  const [agencyError, setAgencyError] = useState<string | null>(null);
  const [agencyConflict, setAgencyConflict] = useState<ConflictingEstablishment | null>(null);
  const [externalEditActionId, setExternalEditActionId] =
    useState<string | null>(null);

  // ID courant : model.id (une fois créé) sinon establishmentId
  const currentEstablishmentId = model?.id ?? establishmentId;

  // Création si pas d'id
  const isCreateMode = !currentEstablishmentId;

  // Suggestions ville / CP
  const [citySuggestions, setCitySuggestions] = useState<CitySuggestion[]>([]);
  const [cityLoading, setCityLoading] = useState(false);
  const cityTimeoutRef = useRef<number | null>(null);

  // Données pour gestion des doublons
  const [allEstablishments, setAllEstablishments] = useState<
    { id: string; nom: string; ville: string | null }[]
  >([]);
  const [duplicateMatches, setDuplicateMatches] = useState<
    { id: string; nom: string; ville: string | null }[]
  >([]);

  // Récupération des profils actifs (commerciaux)
  async function fetchActiveProfiles() {
    const { data: profiles, error } = await supabase
      .from("profiles")
      .select("id, prenom, nom, actif, role")
      .eq("actif", true)
      .neq("role", "contributeur")
      .order("prenom", { ascending: true });

    if (error) {
      console.error("Erreur chargement profils actifs:", error);
      return [];
    }

    const opts = profiles.map((p: any) => ({
      id: p.id,
      label: `${p.prenom ?? ""} ${p.nom ?? ""}`.trim() || "Utilisateur",
    }));

    const { data: userData } = await supabase.auth.getUser();
    const currentUserId = userData.user?.id;

    const currentUserProfile = opts.find((p) => p.id === currentUserId);

    if (currentUserProfile) {
      const filteredOpts = opts.filter((p) => p.id !== currentUserId);
      return [currentUserProfile, ...filteredOpts];
    }

    return opts;
  }

  // Paramètres + commerciaux (mode création)
  async function fetchParamsOnly() {
    const [{ data: p }, activeProfiles] = await Promise.all([
      supabase
        .from("parametrages")
        .select("*")
        .order("valeur", { ascending: true }),
      fetchActiveProfiles(),
    ]);

    setParams(p || []);
    setCommercials(activeProfiles);
    setLoading(false);
  }

  // Liste complète pour détection de doublons
  async function fetchAllEstablishmentsForDuplicates(currentId?: string | null) {
    const { data } = await supabase
      .from("establishments")
      .select("id, nom, ville");

    if (data) {
      const asAny = data as any[];
      const filtered = currentId
        ? asAny.filter((e) => e.id !== currentId)
        : asAny;
      setAllEstablishments(
        filtered.map((e) => ({
          id: e.id as string,
          nom: (e.nom as string) || "",
          ville: (e.ville as string | null) ?? null,
        }))
      );
    } else {
      setAllEstablishments([]);
    }
  }

  async function fetchAll() {
    if (!establishmentId) return;
    setLoading(true);

    const [
      { data: est },
      { data: c },
      { data: a },
      { data: p },
      activeProfiles,
    ] = await Promise.all([
      supabase
        .from("establishments")
        .select(
          `*,
           groupe:groupe_id(valeur),
           secteur:secteur_id(valeur),
           activite:activite_id(valeur),
           concurrent:concurrent_id(valeur),
           commercial:commercial_id(nom, prenom),
           triggered_by:client_triggered_by(nom, prenom)`
        )
        .eq("id", establishmentId)
        .single(),
      supabase
        .from("contacts")
        .select("*")
        .eq("etablissement_id", establishmentId)
        .order("created_at", { ascending: false }),
      supabase
        .from("actions")
        .select(`*, user:user_id(nom, prenom)`)
        .eq("etablissement_id", establishmentId)
        .order("date_action", { ascending: false }),
      supabase
        .from("parametrages")
        .select("*")
        .order("valeur", { ascending: true }),
      fetchActiveProfiles(),
    ]);

    const { data: compHist } = await supabase
      .from("competitors_history")
      .select("coefficient, commentaire")
      .eq("etablissement_id", establishmentId)
      .order("date_info", { ascending: false })
      .limit(1);

    let enriched: any = est || null;
    if (enriched) {
      enriched.coefficient_concurrent =
        compHist && compHist.length > 0 ? compHist[0].coefficient : null;
      if (!enriched.info_concurrent && compHist && compHist.length > 0) {
        enriched.info_concurrent = compHist[0].commentaire;
      }
    }

    setModel(enriched);
    setContacts(c || []);
    setActions(a || []);
    setParams(p || []);
    setCommercials(activeProfiles);
    setLoading(false);

    await fetchAllEstablishmentsForDuplicates(establishmentId);
  }

  // Chargement global
  useEffect(() => {
    if (open) {
      if (establishmentId) {
        void fetchAll();
      } else {
        // Fiche vierge en mode création
        setModel({
          id: null,
          nom: "",
          statut: "prospect",
          potential_rating: null,
          groupe_id: null,
          activite_id: null,
          secteur_id: null,
          adresse: "",
          code_postal: "",
          ville: "",
          commentaire: "",
          concurrent_id: null,
          info_concurrent: "",
          coefficient_concurrent: "",
          latitude: null,
          longitude: null,
          commercial_id: null,
          is_agency: false,
          client_triggered_by: null,
          client_triggered_at: null,
        });
        setContacts([]);
        setActions([]);
        setLoading(true);
        void fetchParamsOnly();
        void fetchAllEstablishmentsForDuplicates(null);
      }
    } else {
      setModel(null);
      setContacts([]);
      setActions([]);
      setParams([]);
      setCommercials([]);
      setCitySuggestions([]);
      setAllEstablishments([]);
      setDuplicateMatches([]);
      setAgencySearch("");
      setAgencyMatches([]);
      setAgencyError(null);
      setAgencyConflict(null);
    }
  }, [open, establishmentId]);

  // Refresh contacts
  async function fetchContactsOnly() {
    if (!currentEstablishmentId) return;
    const { data: c } = await supabase
      .from("contacts")
      .select("*")
      .eq("etablissement_id", currentEstablishmentId)
      .order("created_at", { ascending: false });
    setContacts(c || []);
  }

  // Refresh actions
  async function fetchActionsOnly() {
    if (!currentEstablishmentId) return;
    const { data: a } = await supabase
      .from("actions")
      .select(`*, user:user_id(nom, prenom)`)
      .eq("etablissement_id", currentEstablishmentId)
      .order("date_action", { ascending: false });
    setActions(a || []);
  }

  const saveTimer = useRef<number | null>(null);
  const pendingPatch = useRef<Record<string, unknown>>({});
  const activeSave = useRef<Promise<boolean> | null>(null);
  const latestModel = useRef(model);
  const closing = useRef(false);

  const flushSave = useCallback(async () => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    while (activeSave.current) {
      if (!(await activeSave.current)) return false;
    }
    const draft = latestModel.current;
    if (!draft?.id || !Object.keys(pendingPatch.current).length) return true;
    const patch = pendingPatch.current;
    pendingPatch.current = {};
    const run = async () => {
      setSaving("saving");
      setSaveError(null);
      const full = { ...patch };
      const hasCoefficient = Object.prototype.hasOwnProperty.call(full, "coefficient_concurrent");
      const hasInfo = Object.prototype.hasOwnProperty.call(full, "info_concurrent");
      const raw = hasCoefficient ? full.coefficient_concurrent : draft.coefficient_concurrent;
      const parsed = Number.parseFloat(String(raw ?? "").replace(",", "."));
      delete full.coefficient_concurrent;
      let sheetSaved = false;
      try {
        if (["adresse", "code_postal", "ville"].some((key) => Object.prototype.hasOwnProperty.call(full, key))) {
          const coords = await geocodeAddress(draft.adresse || null, draft.code_postal || null, draft.ville || null);
          full.latitude = coords?.latitude ?? null;
          full.longitude = coords?.longitude ?? null;
        }
        if (Object.keys(full).length) {
          const { data, error } = await supabase.from("establishments").update(full).eq("id", draft.id).select("id").single();
          if (error || !data) throw new Error("La fiche n’a pas été enregistrée. Vérifiez vos droits ou réessayez.");
        }
        sheetSaved = true;
        if (hasCoefficient || hasInfo) {
          const { error } = await supabase.from("competitors_history").insert({
            etablissement_id: draft.id,
            concurrent_nom: draft.concurrent?.valeur || "Non renseigné",
            coefficient: Number.isFinite(parsed) ? parsed : null,
            taux_horaire: null,
            date_info: formatDateToISO(new Date()),
            commentaire: draft.info_concurrent ?? null,
          });
          if (error) throw new Error("La note concurrentielle n’a pas été enregistrée dans l’historique.");
        }
        onUpdate();
        return true;
      } catch (error) {
        const failed = sheetSaved ? Object.fromEntries(Object.entries(patch).filter(([key]) => key === "coefficient_concurrent" || key === "info_concurrent")) : patch;
        pendingPatch.current = { ...failed, ...pendingPatch.current };
        setSaveError(error instanceof Error ? error.message : "Enregistrement impossible.");
        return false;
      } finally {
        setSaving("idle");
      }
    };
    const job = run();
    activeSave.current = job;
    const saved = await job;
    if (activeSave.current === job) activeSave.current = null;
    return saved;
  }, [onUpdate]);

  const requestClose = useCallback(async (afterClose?: () => void) => {
    if (closing.current || converting) return;
    closing.current = true;
    try {
      while (activeSave.current || Object.keys(pendingPatch.current).length) {
        if (!(await flushSave())) return;
      }
      onClose();
      afterClose?.();
    } finally {
      closing.current = false;
    }
  }, [converting, flushSave, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !hasConfirmation && !event.defaultPrevented) void requestClose(); };
    const onLeave = (event: BeforeUnloadEvent) => {
      if (!activeSave.current && !Object.keys(pendingPatch.current).length) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onLeave);
    };
  }, [open, requestClose, hasConfirmation]);

  useEffect(() => {
    setConversion(null);
    setConversionEvidence("");
    setConversionError(null);
    setSaveError(null);
  }, [establishmentId, open]);

  const onChange = (patch: Record<string, unknown>) => {
    if (!model || !canEdit) return;
    latestModel.current = { ...model, ...pendingPatch.current, ...patch };
    setModel((previous: any) => previous ? { ...previous, ...patch } : previous);
    if (!model.id) return;
    pendingPatch.current = { ...pendingPatch.current, ...patch };
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void flushSave(); }, 600);
  };

  const confirmConversion = async () => {
    if (!model?.id || !conversion || converting || !canEdit) return;
    setConverting(true);
    setConversionError(null);
    try {
      while (activeSave.current || Object.keys(pendingPatch.current).length) {
        if (!(await flushSave())) return;
      }
      const { data, error } = await supabase.rpc("convert_crm_establishment", {
        p_establishment_id: model.id, p_kind: conversion,
        p_manual_evidence: conversionEvidence.trim() || null,
      });
      if (error) { setConversionError(error.message); return; }
      setConversion(null);
      setConversionEvidence("");
      if (establishmentId) await fetchAll();
      else setModel((previous: any) => previous ? {
        ...previous, statut: "client", actif: true, client_triggered_at: data?.[0]?.converted_at,
        client_triggered_by: conversion === "apporte" ? previous.commercial_id : null,
        prime_status: conversion === "apporte" ? "a_valider" : "historique",
      } : previous);
      onUpdate();
    } finally {
      setConverting(false);
    }
  };

  // Listes paramétrage
  const groupes = params.filter((p) => p.categorie === "groupe");
  const secteurs = params.filter((p) => p.categorie === "secteur");
  const activites = params.filter((p) => p.categorie === "activite");
  const concurrents = params.filter((p) => p.categorie === "concurrent");

  // Quick actions -> création d'une action + ouverture directe
  const handleQuickAction = async (type: QuickActionType) => {
    if (!currentEstablishmentId) return;

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;

    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, "0");
    const dd = String(today.getDate()).padStart(2, "0");
    const dateStr = `${yyyy}-${mm}-${dd}`;

    const payload = {
      etablissement_id: currentEstablishmentId,
      type,
      date_action: dateStr,
      statut_action: "a_venir" as const,
      commentaire: null,
      user_id: user.id,
      contact_vu: null,
    };

    const { data, error } = await supabase
      .from("actions")
      .insert(payload as any)
      .select("id");

    if (!error && data && data.length > 0) {
      const inserted = data[0];
      setExternalEditActionId(inserted.id);
      await fetchActionsOnly();
    } else {
      await fetchActionsOnly();
    }
  };

  // Gestion ville / code postal : saisie dans un sens ou l'autre
  const handleCityFieldChange = async (
    field: "ville" | "code_postal",
    value: string
  ) => {
    if (field === "ville") {
      onChange({ ville: value });
    } else {
      onChange({ code_postal: value });
    }

    const trimmed = value.trim();
    if (cityTimeoutRef.current) {
      window.clearTimeout(cityTimeoutRef.current);
    }
    if (trimmed.length < 2) {
      setCitySuggestions([]);
      return;
    }

    cityTimeoutRef.current = window.setTimeout(async () => {
      setCityLoading(true);
      const res = await searchCitySuggestions(trimmed);
      setCitySuggestions(res);
      setCityLoading(false);
    }, 250);
  };

  const handleSelectCitySuggestion = (s: CitySuggestion) => {
    onChange({
      ville: s.nom,
      code_postal: s.code_postal,
    });
    setCitySuggestions([]);
  };

  // Nom établissement : maj + détection doublons live
  const handleNameChange = (value: string) => {
    onChange({ nom: value });

    const trimmed = value.trim();
    if (trimmed.length < 3 || allEstablishments.length === 0) {
      setDuplicateMatches([]);
      return;
    }

    const normalizedInput = normalizeText(trimmed);

    const matches = allEstablishments
      .filter((e) => {
        const n = normalizeText(e.nom);
        if (!n) return false;
        return (
          n === normalizedInput ||
          n.includes(normalizedInput) ||
          normalizedInput.includes(n)
        );
      })
      .slice(0, 5);

    setDuplicateMatches(matches);
  };

  // Création en mode création (nom + ville strict, géocodage)
  const handleCreateSave = async () => {
    if (!model) return;

    if (model.id) {
      while (activeSave.current || Object.keys(pendingPatch.current).length) {
        if (!(await flushSave())) return;
      }
      return;
    }

    if (!model.nom?.trim()) {
      void ask({ title: "Nom obligatoire", description: "Renseignez le nom de l’établissement.", notice: true });
      return;
    }
    if (creating.current) return;
    creating.current = true;

    try {
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (userError || !user) {
        void ask({ title: "Session expirée", description: "Reconnectez-vous pour créer cette fiche.", notice: true });
        return;
      }

      const normalizedNom = normalizeText(model.nom);
      const normalizedVille = normalizeText(model.ville);
      const strictDuplicate = normalizedNom && normalizedVille && allEstablishments.find((entry) =>
        normalizeText(entry.nom) === normalizedNom && normalizeText(entry.ville) === normalizedVille
      );
      if (strictDuplicate && await ask({
        title: "Établissement similaire",
        description: `« ${strictDuplicate.nom} » existe déjà à ${strictDuplicate.ville}. Créer quand même une nouvelle fiche ?`,
        action: "Créer la fiche",
      }) === null) return;

      setSaving("saving");
      const coords = await geocodeAddress(
        model.adresse || null,
        model.code_postal || null,
        model.ville || null
      );

      const userId = user.id;

      const payload: any = {
        nom: model.nom.trim(),
        statut: "prospect",
        potential_rating: model.potential_rating ?? null,
        groupe_id: model.groupe_id || null,
        activite_id: model.activite_id || null,
        secteur_id: model.secteur_id || null,
        adresse: model.adresse || null,
        code_postal: model.code_postal || null,
        ville: model.ville || null,
        commentaire: model.commentaire || null,
        concurrent_id: model.concurrent_id || null,
        info_concurrent: model.info_concurrent || null,
        commercial_id: model.is_agency ? null : model.commercial_id || userId,
        is_agency: !!model.is_agency,
        latitude: coords ? coords.latitude : null,
        longitude: coords ? coords.longitude : null,
      };

      const { data, error } = await supabase
        .from("establishments")
        .insert(payload)
        .select("id")
        .single();

      if (error) {
        console.error("Erreur création établissement", error);
        void ask({ title: "Création impossible", description: error.message || "Le serveur a refusé la création.", notice: true });
        return;
      }

      if (!data) {
        void ask({ title: "Fiche non relue", description: "La création est terminée, mais le serveur n’a retourné aucune fiche.", notice: true });
        return;
      }

      // On passe en mode édition sans fermer la fiche
      setModel((prev: any) => (prev ? { ...prev, id: data.id } : prev));
      await fetchAllEstablishmentsForDuplicates(data.id);
      setDuplicateMatches([]);

      onUpdate();
    } catch (err: any) {
      console.error("Exception création établissement", err);
      void ask({ title: "Création impossible", description: "Une erreur inattendue est survenue.", notice: true });
    } finally {
      creating.current = false;
      setSaving("idle");
    }
  };

  // Blur sur le nom : si on est en création et nom renseigné, on crée
  const handleNameBlur = async () => {
    if (!model) return;
    if (model.id) return;
    if (!model.nom || model.nom.trim() === "") return;
    await handleCreateSave();
  };

  const searchAgencyClients = async () => {
    const q = (agencySearch || model?.nom || "").trim();
    if (q.length < 2 || agencySearching) return;
    setAgencySearching(true);
    setAgencyError(null);
    setAgencyConflict(null);
    try {
      const { data, error } = await supabase.functions.invoke("sync-agency-actuals", {
        body: { operation: "search_agency_clients", q },
      });
      if (error || data?.error) {
        const failure = await readEdgeFailure(error, "Recherche agence impossible.", data);
        setAgencyError(failure.message);
        return;
      }
      setAgencyMatches(Array.isArray(data?.clients) ? data.clients : []);
    } catch {
      setAgencyError("Recherche agence impossible.");
    } finally {
      setAgencySearching(false);
    }
  };

  const linkAgencyClient = async (client: any) => {
    if (!currentEstablishmentId || agencyLinkingId) return;
    const answer = await ask({
      title: "Rapprocher avec l’App Agence",
      description: `Lier cette fiche CRM à « ${client.nom} » (matricule ${client.erpClientCode}) ?`,
      action: "Rapprocher",
    });
    if (answer === null) return;
    setAgencyLinkingId(client.agencyClientId);
    setAgencyError(null);
    setAgencyConflict(null);
    try {
      const { data, error } = await supabase.functions.invoke("sync-agency-actuals", {
        body: {
          operation: "link_agency_client",
          establishmentId: currentEstablishmentId,
          agencyClientId: client.agencyClientId,
          erpClientCode: client.erpClientCode,
        },
      });
      if (error || data?.error) {
        const failure = await readEdgeFailure(error, "Rapprochement impossible.", data);
        setAgencyError(failure.message);
        setAgencyConflict(failure.conflict);
        return;
      }
      setModel((current: any) => current ? { ...current, ...data.client } : current);
      setAgencyMatches([]);
      onUpdate();
    } catch {
      setAgencyError("Rapprochement impossible.");
    } finally {
      setAgencyLinkingId(null);
    }
  };

  // Option courante de potentiel (badge)
  const currentPotentialOption: PotentialOption | null = model?.potential_rating
    ? POTENTIAL_OPTIONS.find((opt) => opt.value === model.potential_rating) ||
      null
    : null;

  if (!open) return null;

  // Infos méta
  const createdAtLabel = formatDateTime(model?.created_at);
  const updatedAtLabel = formatDateTime(model?.updated_at);

  const creatorName =
    model?.commercial &&
    (model.commercial.prenom || model.commercial.nom)
      ? `${model.commercial.prenom ?? ""} ${
          model.commercial.nom ?? ""
        }`.trim()
      : null;

  const triggeredByName =
    model?.triggered_by &&
    (model.triggered_by.prenom || model.triggered_by.nom)
      ? `${model.triggered_by.prenom ?? ""} ${
          model.triggered_by.nom ?? ""
        }`.trim()
      : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end pointer-events-none">
      {dialog}
      {/* Overlay clicable derrière la fiche */}
      <div className="absolute inset-0" onClick={() => void requestClose()} />
      {/* Fiche client à droite */}
      <div className="relative w-full max-w-5xl bg-white shadow-xl h-full overflow-y-auto border-l border-slate-200 pointer-events-auto">
        <EstablishmentHeader
          establishment={model}
          loading={loading}
          saving={saving === "saving"}
          onEstablishmentChange={onChange}
          onSave={handleCreateSave} // ne ferme plus la fiche
          onClose={() => void requestClose()}
          onQuickAction={handleQuickAction}
        />

        {/* Bandeau infos "Créé / Modifié" */}
        {model &&
          (createdAtLabel ||
            updatedAtLabel ||
            triggeredByName ||
            model.client_triggered_at) && (
            <div className="px-6 pt-3 pb-2 border-b border-slate-100 text-xs text-slate-500 flex flex-wrap gap-x-6 gap-y-1">
              {createdAtLabel && (
                <div>
                  <span className="font-medium">Créé le</span>{" "}
                  {createdAtLabel}
                  {creatorName && (
                    <>
                      {" "}
                      par{" "}
                      <span className="font-medium">{creatorName}</span>
                    </>
                  )}
                </div>
              )}
              {updatedAtLabel && (
                <div>
                  <span className="font-medium">Modifié le</span>{" "}
                  {updatedAtLabel}
                </div>
              )}
              {model.statut === "client" &&
                (triggeredByName || model.client_triggered_at) && (
                  <div>
                    <span className="font-medium">Déclenchement client</span>
                    {triggeredByName && (
                      <span className="ml-1 font-medium">
                        {triggeredByName}
                      </span>
                    )}
              {model.statut === "client" && model.is_agency && <span>Portefeuille Agence · sans prime</span>}
              {model.statut === "client" && !model.is_agency && model.prime_status && <span>
                {model.prime_status === "a_valider" ? "Prime en attente de validation"
                  : model.prime_status === "validee" ? "Éligibilité à la prime validée"
                  : model.prime_status === "refusee" ? "Éligibilité à la prime refusée"
                  : "Client historique sans prime d’apport"}
              </span>}
                    {model.client_triggered_at && (
                      <span className="ml-1">
                        le{" "}
                        {new Date(
                          model.client_triggered_at
                        ).toLocaleDateString("fr-FR")}
                      </span>
                    )}
                  </div>
                )}
            </div>
          )}

        <div className="p-6">
          {loading ? (
            <div className="space-y-4">
              <div className="h-4 bg-slate-200 rounded animate-pulse" />
              <div className="h-4 bg-slate-200 rounded animate-pulse w-3/4" />
            </div>
          ) : !model ? (
            <div className="text-center text-slate-500 py-8">
              Établissement non trouvé
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-[520px,1fr] gap-6">
              {/* Colonne gauche */}
              <div className="space-y-6">
                {model.statut === "client" && !model.agency_client_id && currentEstablishmentId && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-5 shadow-sm">
                    <h3 className="flex items-center gap-2 font-semibold text-slate-900"><Link2 className="h-5 w-5 text-[#840404]" />Rapprochement avec l’app agence</h3>
                    <p className="mt-1 text-sm text-slate-600">Recherchez un client existant par nom ou matricule. Aucun client agence ne sera créé automatiquement.</p>
                    <div className="mt-3 flex gap-2"><Input value={agencySearch} onChange={(event) => setAgencySearch(event.target.value)} placeholder={model.nom || "Nom ou matricule"} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void searchAgencyClients(); } }} /><Button type="button" variant="outline" onClick={() => void searchAgencyClients()} disabled={agencySearching}><Search className="mr-2 h-4 w-4" />{agencySearching ? "Recherche…" : "Rechercher"}</Button></div>
                    {agencyError && <p role="alert" className="mt-2 text-sm text-red-700">{agencyError}</p>}
                    {agencyConflict && <Button type="button" variant="outline" size="sm" className="mt-2"
                      onClick={() => void requestClose(() => navigate(`/etablissements?fiche=${encodeURIComponent(agencyConflict.id)}`))}>
                      Ouvrir la fiche déjà liée · {agencyConflict.nom}
                    </Button>}
                    {agencyMatches.length > 0 && <div className="mt-3 space-y-2">{agencyMatches.map((client) => <div key={client.agencyClientId} className="flex items-center justify-between gap-3 rounded-lg border bg-white p-3"><div><p className="font-medium text-slate-900">{client.nom}</p><p className="text-xs text-slate-500">Matricule {client.erpClientCode}{client.ville ? ` · ${client.ville}` : ""}{client.siret ? ` · SIRET ${client.siret}` : ""}</p></div><Button type="button" size="sm" onClick={() => void linkAgencyClient(client)} disabled={agencyLinkingId !== null}>{agencyLinkingId === client.agencyClientId ? "Liaison…" : "Rapprocher"}</Button></div>)}</div>}
                    {!agencySearching && agencySearch && agencyMatches.length === 0 && !agencyError && <p className="mt-2 text-sm text-slate-500">Aucun résultat. La fiche reste simplement non rapprochée.</p>}
                  </div>
                )}
                {/* Informations */}
                <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
                  <h3 className="font-semibold text-slate-900 mb-4 flex items-center gap-2 text-[15px]">
                    <Building2 className="h-5 w-5 text-[#840404]" /> Informations
                  </h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-slate-700">
                        Statut
                      </label>
                      <Select
                        value={model.statut || "prospect"}
                        disabled={!canEdit || isCreateMode || converting}
                        onValueChange={(value) => {
                          if (value === "client" && model.statut !== "client") setConversion("historique");
                          else if (value !== model.statut) onChange({ statut: value });
                        }}
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="prospect" disabled={model.statut !== "prospect"}>Prospect</SelectItem>
                          <SelectItem value="client">Client</SelectItem>
                          <SelectItem value="ancien_client">
                            Ancien client
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="col-span-2">
                      <label className="text-sm font-medium text-slate-700">
                        Commercial attribué
                      </label>
                      <Select
                        disabled={!isAdmin || converting}
                        value={model.is_agency ? "agency" : model.commercial_id || "none"}
                        onValueChange={async (value) => {
                          const isAgency = value === "agency";
                          if (isAgency && (model.prime_status === "a_valider" || model.prime_status === "validee")
                            && await ask({
                              title: "Rattacher la fiche à l’Agence",
                              description: "Ce changement retire l’éligibilité à la prime. Les primes déjà confirmées sont conservées.",
                              action: "Rattacher à l’Agence",
                            }) === null) return;
                          if (isAgency && conversion) setConversion("historique");
                          onChange({ is_agency: isAgency, commercial_id: value === "none" || isAgency ? null : value });
                        }}
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue placeholder="Non renseigné" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Non renseigné</SelectItem>
                          {(isAdmin || model.is_agency) && <SelectItem value="agency">Agence</SelectItem>}
                          {commercials.map((c: any) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {saveError && <div role="alert" className="col-span-2 rounded-md border p-3 text-sm text-red-800">
                      <p>{saveError}</p><Button type="button" variant="outline" size="sm" onClick={() => void flushSave()}>Réessayer</Button>
                    </div>}
                    {!canEdit && <p className="col-span-2 text-sm text-slate-600">Cette fiche est en lecture seule pour votre compte.</p>}
                    {conversion && <div className="col-span-2 space-y-3 rounded-lg border p-4">
                      <p className="font-semibold">Confirmer le passage en client</p>
                      <p className="text-sm">Responsable : {model.is_agency ? "Agence" : commercials.find((item) => item.id === model.commercial_id)?.label ?? "à attribuer"}</p>
                      <label className="block text-sm">Type de conversion
                        <select className="ml-2 rounded-md border p-2" disabled={converting} value={conversion} onChange={(event) => setConversion(event.target.value as "historique" | "apporte")}>
                          <option value="historique">Client historique</option>
                          {!model.is_agency && <option value="apporte">Client apporté · prime à valider</option>}
                        </select>
                      </label>
                      {conversion === "apporte" && <p className="text-sm text-slate-600">La direction statue sur la prime depuis l’App Agence. La date de déclenchement est enregistrée dès la déclaration.</p>}
                      {conversion === "apporte" && <label className="block text-sm">Éléments d’historique pour un ancien client
                        <Textarea disabled={converting} maxLength={1000} value={conversionEvidence} onChange={(event) => setConversionEvidence(event.target.value)} placeholder="Source et période contrôlées dans l’App Agence. Confirmer l’absence de CA et de planification pendant douze mois." />
                      </label>}
                      {conversionError && <p role="alert" className="text-sm text-red-800">{conversionError}</p>}
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" disabled={converting || (!model.commercial_id && !model.is_agency)} onClick={() => void confirmConversion()}>Valider la conversion</Button>
                        <Button type="button" variant="outline" disabled={converting} onClick={() => setConversion(null)}>Annuler</Button>
                      </div>
                    </div>}

                    {/* Nom + alerte doublons */}
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-slate-700">
                        Nom
                      </label>
                      <Input
                        className="mt-1"
                        value={model.nom || ""}
                        onChange={(e) => handleNameChange(e.target.value)}
                        onBlur={handleNameBlur}
                        placeholder="Nom de l'établissement"
                      />
                      {duplicateMatches.length > 0 && (
                        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                          <p className="font-medium mb-1">
                            Attention : établissement similaire déjà présent
                            dans votre base.
                          </p>
                          <ul className="space-y-0.5">
                            {duplicateMatches.map((e) => (
                              <li
                                key={e.id}
                                className="flex items-center justify_between"
                              >
                                <span className="font-semibold">
                                  {e.nom}
                                </span>
                                <span className="text-[11px] text-amber-800">
                                  {e.ville || "Ville non renseignée"}
                                </span>
                              </li>
                            ))}
                          </ul>
                          <p className="mt-1 text-[11px]">
                            Vous pouvez continuer la création si nécessaire.
                          </p>
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="text-sm font-medium text-slate-700">
                        Groupe
                      </label>
                      <Select
                        value={model.groupe_id || "none"}
                        onValueChange={(v) =>
                          onChange({
                            groupe_id: v === "none" ? null : v,
                          })
                        }
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue placeholder="Sélectionner" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Aucun</SelectItem>
                          {groupes.map((g: any) => (
                            <SelectItem key={g.id} value={g.id}>
                              {g.valeur}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label className="text-sm font-medium text-slate-700">
                        Activité
                      </label>
                      <Select
                        value={model.activite_id || "none"}
                        onValueChange={(v) =>
                          onChange({
                            activite_id: v === "none" ? null : v,
                          })
                        }
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue placeholder="Sélectionner" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Aucune</SelectItem>
                          {activites.map((a: any) => (
                            <SelectItem key={a.id} value={a.id}>
                              {a.valeur}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label className="text-sm font-medium text-slate-700">
                        Secteur
                      </label>
                      <Select
                        value={model.secteur_id || "none"}
                        onValueChange={(v) =>
                          onChange({
                            secteur_id: v === "none" ? null : v,
                          })
                        }
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue placeholder="Sélectionner" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Aucun</SelectItem>
                          {secteurs.map((s: any) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.valeur}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-slate-700">
                        Adresse
                      </label>
                      <Input
                        className="mt-1"
                        value={model.adresse || ""}
                        onChange={(e) =>
                          onChange({ adresse: e.target.value })
                        }
                      />
                    </div>
                    <div>
                      <label className="text-sm font-medium text-slate-700">
                        Code postal
                      </label>
                      <Input
                        className="mt-1"
                        value={model.code_postal || ""}
                        onChange={(e) =>
                          handleCityFieldChange(
                            "code_postal",
                            e.target.value
                          )
                        }
                        placeholder="Ex : 69003"
                      />
                    </div>
                    <div>
                      <label className="text-sm font-medium text-slate-700">
                        Ville
                      </label>
                      <Input
                        className="mt-1"
                        value={model.ville || ""}
                        onChange={(e) =>
                          handleCityFieldChange("ville", e.target.value)
                        }
                        placeholder="Ex : Lyon"
                      />
                      {cityLoading && (
                        <p className="text-[11px] text-slate-400 mt-1">
                          Recherche des communes...
                        </p>
                      )}
                      {!cityLoading && citySuggestions.length > 0 && (
                        <div className="mt-1 max-h-40 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-sm text-xs">
                          {citySuggestions.map((s) => (
                            <button
                              key={`${s.nom}-${s.code_postal}`}
                              type="button"
                              onClick={() =>
                                handleSelectCitySuggestion(s)
                              }
                              className="w-full px-2 py-1 text-left hover:bg-blue-50 flex justify-between"
                            >
                              <span>{s.nom}</span>
                              <span className="text-slate-500">
                                {s.code_postal}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {model.code_postal && (
                        <p className="text-[11px] text-slate-500 mt-1">
                          Code postal sélectionné :{" "}
                          <span className="font-semibold">
                            {model.code_postal}
                          </span>
                        </p>
                      )}
                    </div>
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-slate-700">
                        Commentaire
                      </label>
                      <Textarea
                        rows={3}
                        className="mt-1 resize-none"
                        value={model.commentaire || ""}
                        onChange={(e) =>
                          onChange({ commentaire: e.target.value })
                        }
                      />
                    </div>
                  </div>
                </div>

                {/* Contacts */}
                <EstablishmentContacts
                  contacts={contacts}
                  establishmentId={currentEstablishmentId}
                  canEdit={canEdit}
                  onContactsUpdate={fetchContactsOnly}
                />

                {/* Concurrence */}
                <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
                  <h3 className="font-semibold text-slate-900 mb-4 flex items-center gap-2 text-[15px]">
                    <Target className="h-5 w-5 text-[#840404]" /> Concurrence
                  </h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-slate-700">
                        Concurrent
                      </label>
                      <Select
                        value={model.concurrent_id || "none"}
                        onValueChange={(v) =>
                          onChange({
                            concurrent_id: v === "none" ? null : v,
                          })
                        }
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue placeholder="Sélectionner" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Aucun</SelectItem>
                          {concurrents.map((c: any) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.valeur}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label className="text-sm font-medium text-slate-700">
                        Coefficient
                      </label>
                      <div className="relative mt-1">
                        <TrendingUp className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <Input
                          className="pl-10"
                          inputMode="decimal"
                          placeholder="0,0 – 10,0"
                          value={model.coefficient_concurrent ?? ""}
                          onChange={(e) =>
                            onChange({
                              coefficient_concurrent: e.target.value,
                            })
                          }
                        />
                      </div>
                    </div>
                    <div className="col-span-2">
                      <label className="text-sm font-medium text-slate-700">
                        Infos
                      </label>
                      <Textarea
                        rows={3}
                        className="mt-1 resize-none"
                        value={model.info_concurrent || ""}
                        onChange={(e) =>
                          onChange({
                            info_concurrent: e.target.value,
                          })
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Colonne droite : potentiel + timeline */}
              <div className="space-y-6">
                {/* Section Notation du potentiel */}
                <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
                  <h3 className="font-semibold text-slate-900 mb-4 flex items-center justify-between text-[15px]">
                    <span className="flex items-center gap-2">
                      <Handshake className="h-5 w-5 text-[#840404]" />
                      Potentiel &amp; suivi
                    </span>
                    {currentPotentialOption && (
                      <div
                        className={`px-2 py-1 border text-xs rounded-md flex items-center gap-1 ${currentPotentialOption.colorClass}`}
                      >
                        {currentPotentialOption.icon}
                        <span className="font-medium">
                          {currentPotentialOption.label}
                        </span>
                      </div>
                    )}
                  </h3>

                  <label className="text-sm font-medium text-slate-700 mb-2 block">
                    Notation du potentiel client
                  </label>
                  <Select
                    value={model.potential_rating ?? "non_renseigne"}
                    onValueChange={(v: string) =>
                      onChange({
                        potential_rating:
                          v === "non_renseigne" ? null : v,
                      })
                    }
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder="Non renseigné" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="non_renseigne">
                        Non renseigné
                      </SelectItem>
                      {POTENTIAL_OPTIONS.map((option) => (
                        <SelectItem
                          key={option.value}
                          value={option.value}
                        >
                          <div className="flex items-center gap-2">
                            {option.icon}
                            <span>{option.label}</span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {currentEstablishmentId && <ConventionsFiche establishmentId={currentEstablishmentId} />}

                {/* Timeline */}
                {currentEstablishmentId && (
                  <EstablishmentTimeline
                    actions={actions}
                    loading={loading}
                    establishmentId={currentEstablishmentId}
                    onChanged={fetchActionsOnly}
                    externalEditActionId={externalEditActionId}
                    onResetExternalEdit={() =>
                      setExternalEditActionId(null)
                    }
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// Pour satisfaire à la fois les imports nommés et les imports par défaut
export default EstablishmentSheet;
