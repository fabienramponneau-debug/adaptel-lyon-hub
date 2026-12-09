// src/pages/Map.tsx

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { MarkerClusterGroup } from "leaflet.markercluster";
import { Map as MapIcon, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import MapEstablishmentModal from "@/components/MapEstablishmentModal";

type EstablishmentStatus = "prospect" | "client" | "ancien_client";

interface Establishment {
  id: string;
  nom: string;
  statut: EstablishmentStatus;
  latitude: number | null;
  longitude: number | null;
  ville: string | null;
  adresse: string | null;
  code_postal: string | null;
}

type StatusFilter = "all" | EstablishmentStatus;
type CrmMarker = L.Marker & { crmName: string; crmStatus: EstablishmentStatus };

const LABEL_ZOOM = 15;

const defaultCenter: [number, number] = [45.7578, 4.832];
const defaultZoom = 12;

const MapPage = () => {

  const [establishments, setEstablishments] = useState<Establishment[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchTerm, setSearchTerm] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<MarkerClusterGroup | null>(null);

  const escapeHtml = (str: string): string =>
    str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");

  // Init Leaflet
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapRef.current) return;

    const map = L.map(mapContainerRef.current).setView(defaultCenter, defaultZoom);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Load establishments with coords
  const fetchEstablishments = useCallback(async () => {
    setLoading(true);

    const { data, error } = await supabase
      .from("establishments")
      .select(
        "id, nom, statut, latitude, longitude, ville, adresse, code_postal"
      )
      .not("latitude", "is", null)
      .not("longitude", "is", null);

    if (error) {
      console.error("Erreur chargement établissements pour la carte :", error);
      setEstablishments([]);
      setLoading(false);
      return;
    }

    const items: Establishment[] = (data || []).map((e: any) => ({
      id: e.id as string,
      nom: e.nom as string,
      statut: e.statut as EstablishmentStatus,
      latitude: e.latitude as number | null,
      longitude: e.longitude as number | null,
      ville: (e.ville as string | null) ?? null,
      adresse: (e.adresse as string | null) ?? null,
      code_postal: (e.code_postal as string | null) ?? null,
    }));

    setEstablishments(items);
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchEstablishments();
  }, [fetchEstablishments]);

  // Filter + search
  const filteredEstablishments = useMemo(() => {
    return establishments.filter((e) => {
      if (!e.latitude || !e.longitude) return false;

      if (statusFilter !== "all" && e.statut !== statusFilter) {
        return false;
      }

      if (searchTerm.trim().length > 0) {
        const q = searchTerm.trim().toLowerCase();
        const nameMatch = e.nom.toLowerCase().includes(q);
        const cityMatch = (e.ville || "").toLowerCase().includes(q);
        return nameMatch || cityMatch;
      }

      return true;
    });
  }, [establishments, statusFilter, searchTerm]);

  // Colors par statut
  const getStatusColor = (statut: EstablishmentStatus): string => {
    switch (statut) {
      case "client":
        return "#16a34a"; // vert
      case "prospect":
        return "#f97316"; // orange
      case "ancien_client":
        return "#6b7280"; // gris
      default:
        return "#6b7280";
    }
  };

  const getStatusLabel = (statut: EstablishmentStatus): string => {
    switch (statut) {
      case "client":
        return "Client actuel";
      case "prospect":
        return "Prospect";
      case "ancien_client":
        return "Ancien client";
      default:
        return statut;
    }
  };

  const createDotIcon = (statut: EstablishmentStatus): L.DivIcon => {
    const color = getStatusColor(statut);
    return L.divIcon({
      className: "",
      iconSize: [14, 14],
      iconAnchor: [7, 7],
      html: `<span style="box-sizing:border-box;display:block;width:14px;height:14px;border-radius:999px;background:${color};border:2px solid #fff;box-shadow:0 1px 3px rgba(15,23,42,.35)"></span>`,
    });
  };

  // Maj des marqueurs + popup HTML propre
  useEffect(() => {
    if (!mapRef.current) return;
    const map = mapRef.current;

    if (markersLayerRef.current) {
      markersLayerRef.current.clearLayers();
      map.removeLayer(markersLayerRef.current);
    }

    const layer = new MarkerClusterGroup({
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      spiderfyOnMaxZoom: true,
      disableClusteringAtZoom: 13,
      maxClusterRadius: 40,
      clusterLabel: (cluster) => `${cluster.getChildCount()} établissements`,
      iconCreateFunction: (cluster) => L.divIcon({
        className: "",
        iconSize: [34, 34],
        iconAnchor: [17, 17],
        html: `<span style="box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:999px;background:#840404;color:#fff;font:700 12px/1 system-ui,sans-serif;border:2px solid #fff;box-shadow:0 1px 3px rgba(132,4,4,.35)">${cluster.getChildCount()}</span>`,
      }),
    });
    layer.addTo(map);
    markersLayerRef.current = layer;

    if (filteredEstablishments.length === 0) {
      map.setView(defaultCenter, defaultZoom);
      return;
    }

    const bounds: L.LatLngExpression[] = [];
    const markers: CrmMarker[] = [];

    filteredEstablishments.forEach((e) => {
      if (e.latitude == null || e.longitude == null) return;

      const marker = L.marker([e.latitude, e.longitude], {
        icon: createDotIcon(e.statut),
        riseOnHover: true,
      }) as CrmMarker;
      marker.crmName = e.nom;
      marker.crmStatus = e.statut;

      const color = getStatusColor(e.statut);
      const statusLabel = getStatusLabel(e.statut);

      // Adresse complète
      const addressLines: string[] = [];
      if (e.adresse) {
        addressLines.push(escapeHtml(e.adresse));
      }
      const cityParts: string[] = [];
      if (e.code_postal) cityParts.push(escapeHtml(e.code_postal));
      if (e.ville) cityParts.push(escapeHtml(e.ville));
      if (cityParts.length) {
        addressLines.push(cityParts.join(" "));
      }

      const addressHtml =
        addressLines.length > 0
          ? `<div style="color:#4b5563;font-size:12px;margin-top:2px;line-height:1.3;">
               ${addressLines.join("<br/>")}
             </div>`
          : "";

      const popupHtml =
        `<div style="font-size:13px;min-width:180px;max-width:240px;">` +
        `<div style="font-weight:600;margin-bottom:2px;">${escapeHtml(
          e.nom
        )}</div>` +
        addressHtml +
        `<div style="margin-top:6px;display:inline-flex;align-items:center;gap:6px;font-size:11px;">
           <span style="width:8px;height:8px;border-radius:999px;background:${color};display:inline-block;"></span>
           <span style="color:#374151;">${statusLabel}</span>
         </div>` +
        `<button 
            type="button"
            data-open-prospect="${e.id}"
            style="
              margin-top:10px;
              padding:6px 10px;
              width:100%;
              font-size:12px;
              border-radius:999px;
              border:none;
              cursor:pointer;
              background:#111827;
              color:white;
            "
        >
          Fiche client
        </button>` +
        `</div>`;

      marker.bindPopup(popupHtml);

      marker.on("popupopen", (event) => {
        const popupEl = event.popup.getElement() as HTMLElement | null;
        if (!popupEl) return;

        const btn = popupEl.querySelector(
          `[data-open-prospect="${e.id}"]`
        ) as HTMLButtonElement | null;

        if (btn) {
          btn.onclick = () => {
            setSelectedId(e.id);
            setModalOpen(true);
          };
        }
      });

      markers.push(marker);
      bounds.push([e.latitude, e.longitude]);
    });

    layer.addLayers(markers);

    const updateLabels = () => {
      const zoom = map.getZoom();
      const showNames = zoom >= LABEL_ZOOM;
      const view = map.getBounds().pad(0.15);
      const placed: { x: number; y: number; w: number; h: number }[] = [];
      markers.forEach((marker) => {
        const fullName = marker.crmName;
        const shortName = fullName.length > 22 ? `${fullName.slice(0, 21)}…` : fullName;
        let permanent = false;
        if (showNames && view.contains(marker.getLatLng())) {
          const point = map.latLngToContainerPoint(marker.getLatLng());
          const width = Math.min(148, 14 + shortName.length * 6.2);
          const rect = { x: point.x - width / 2, y: point.y - 24, w: width, h: 16 };
          const overlaps = placed.some((other) =>
            rect.x < other.x + other.w && rect.x + rect.w > other.x &&
            rect.y < other.y + other.h && rect.y + rect.h > other.y);
          if (!overlaps) {
            placed.push(rect);
            permanent = true;
          }
        }
        const label = permanent ? shortName : fullName;
        const current = marker.getTooltip();
        const same = current?.options.permanent === permanent && current.getContent() === escapeHtml(label);
        if (same) return;
        marker.unbindTooltip();
        marker.bindTooltip(escapeHtml(label), {
          permanent,
          direction: "top",
          offset: [0, -10],
          opacity: 1,
          className: `crm-map-label crm-map-label-${marker.crmStatus}`,
        });
      });
    };
    updateLabels();
    map.on("zoomend", updateLabels);
    map.on("moveend", updateLabels);

    if (bounds.length > 0) {
      const latLngBounds = L.latLngBounds(bounds);
      map.fitBounds(latLngBounds, { padding: [50, 50] });
    } else {
      map.setView(defaultCenter, defaultZoom);
    }

    return () => {
      map.off("zoomend", updateLabels);
      map.off("moveend", updateLabels);
    };
  }, [filteredEstablishments, defaultCenter, defaultZoom]);

  const handleCloseModal = () => {
    setModalOpen(false);
    setSelectedId(null);
  };

  return (
    <div className="space-y-6 flex flex-col h-[calc(100vh-100px)]">
      {/* Header */}
      <div className="flex flex-col gap-2 mb-2">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-[#840404]/10 rounded-lg">
            <MapIcon className="h-6 w-6 text-[#840404]" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              Carte des Établissements
            </h1>
            <p className="text-slate-600 text-sm">
              Visualisation géographique avec filtres, recherche et prospection rapide.
            </p>
          </div>
        </div>
      </div>

      {/* Filtres & recherche */}
      <Card className="border border-slate-200 shadow-sm p-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium text-slate-700">Afficher :</span>

          <Button
            size="sm"
            variant={statusFilter === "all" ? "default" : "outline"}
            onClick={() => setStatusFilter("all")}
            className="h-8 text-xs"
          >
            Tous ({establishments.length})
          </Button>

          <Button
            size="sm"
            variant={statusFilter === "prospect" ? "default" : "outline"}
            onClick={() => setStatusFilter("prospect")}
            className="h-8 text-xs"
          >
            Prospects
          </Button>

          <Button
            size="sm"
            variant={statusFilter === "client" ? "default" : "outline"}
            onClick={() => setStatusFilter("client")}
            className="h-8 text-xs"
          >
            Clients
          </Button>

          <Button
            size="sm"
            variant={statusFilter === "ancien_client" ? "default" : "outline"}
            onClick={() => setStatusFilter("ancien_client")}
            className="h-8 text-xs"
          >
            Anciens clients
          </Button>

          <div className="ml-auto flex items-center gap-2 min-w-[220px]">
            <Input
              placeholder="Rechercher (nom ou ville)..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="h-8 text-sm"
            />
            {loading && (
              <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
            )}
          </div>
        </div>
      </Card>

      {/* Carte */}
      <div className="flex-1 min-h-0 relative rounded-lg overflow-hidden border border-slate-200 shadow-sm">
        <div ref={mapContainerRef} className="w-full h-full" />
        <div className="pointer-events-none absolute bottom-3 left-3 z-[500] flex items-center gap-3 rounded-md border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 shadow-sm">
          <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full border-2 border-white shadow-sm" style={{ background: "#16a34a" }} />Client</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full border-2 border-white shadow-sm" style={{ background: "#f97316" }} />Prospect</span>
          <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full border-2 border-white shadow-sm" style={{ background: "#6b7280" }} />Ancien client</span>
        </div>
      </div>

      {/* Modale de prospection / fiche "light" */}
      <MapEstablishmentModal
        establishmentId={selectedId}
        open={modalOpen}
        onClose={handleCloseModal}
      />
    </div>
  );
};

export default MapPage;
