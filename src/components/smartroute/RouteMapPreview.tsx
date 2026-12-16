import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

export function RouteMapPreview({ points, legs }: { points: any[]; legs: number[][][] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current).setView([-23.55, -46.63], 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !points?.length) return;
    const layer = L.layerGroup().addTo(map);
    (legs || []).forEach((leg) => {
      if (Array.isArray(leg) && leg.length) L.polyline(leg as [number, number][], { color: "#2563eb", weight: 4, opacity: 0.75 }).addTo(layer);
    });
    points.forEach((p: any) => {
      const isDepot = !!p.is_depot;
      const icon = L.divIcon({
        className: "",
        html: `<div style="background:${isDepot ? "#16a34a" : "#2563eb"};color:#fff;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35)">${isDepot ? "CD" : p.sequence}</div>`,
        iconSize: [26, 26], iconAnchor: [13, 13],
      });
      L.marker([p.lat, p.lng], { icon })
        .bindTooltip(isDepot ? "Centro de Distribuição" : `#${p.sequence} · ${p.pdv_name || ""}`)
        .addTo(layer);
    });
    const bounds = points.map((p: any) => [p.lat, p.lng] as [number, number]);
    if (bounds.length) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
    return () => { layer.remove(); };
  }, [points, legs]);

  return <div ref={containerRef} className="h-80 w-full rounded border" />;
}
