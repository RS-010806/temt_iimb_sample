"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import { Map as MapIcon } from "lucide-react";
import type { LatLon, TransportMode } from "@temt/calculator";
import type { Map as LeafletMap } from "leaflet";

export interface MapStop extends LatLon { label: string; role: "origin" | "destination" | "stop" }
export interface MapLeg {
  mode: TransportMode;
  /** The route as TEMT measured it (rail track, sea lanes); without it the leg is drawn between its two ends. */
  path?: LatLon[];
  from: LatLon;
  to: LatLon;
}

const MODE_COLOR_VAR: Record<TransportMode, string> = { road: "--mode-road", rail: "--mode-rail", air: "--mode-air", sea: "--mode-sea", iww: "--mode-iww" };

/** Points along the great circle, so a flight is drawn the way it is measured. */
function arc(a: LatLon, b: LatLon, steps = 48): LatLon[] {
  const rad = Math.PI / 180, deg = 180 / Math.PI;
  const [lat1, lon1, lat2, lon2] = [a.lat * rad, a.lon * rad, b.lat * rad, b.lon * rad];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2));
  if (d === 0) return [a, b];
  return Array.from({ length: steps + 1 }, (_, i) => {
    const f = i / steps, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(lat1) * Math.cos(lon1) + B * Math.cos(lat2) * Math.cos(lon2);
    const y = A * Math.cos(lat1) * Math.sin(lon1) + B * Math.cos(lat2) * Math.sin(lon2);
    const z = A * Math.sin(lat1) + B * Math.sin(lat2);
    return { lat: Math.atan2(z, Math.sqrt(x * x + y * y)) * deg, lon: Math.atan2(y, x) * deg };
  });
}

/** Longitudes made continuous, so a voyage across the Pacific is not drawn back across the whole map. */
function unwrap(points: LatLon[]): [number, number][] {
  const out: [number, number][] = [];
  let shift = 0;
  points.forEach((point, i) => {
    if (i > 0) {
      const delta = point.lon + shift - out[i - 1]![1];
      if (delta > 180) shift -= 360; else if (delta < -180) shift += 360;
    }
    out.push([point.lat, point.lon + shift]);
  });
  return out;
}

/**
 * Interactive map of a shipment: the stops and each leg in its mode's colour, along the measured route where TEMT has
 * one (rail track, sea lanes, great circle for flights) and as a dashed straight line for road estimates.
 * Base map: OpenStreetMap's standard tiles (free with attribution under the OSMF tile usage policy), shown in grey
 * so the routes stand out. CARTO's free basemaps now require an API key.
 */
export function RouteMap({ stops, legs, height = 220, caption }: { stops: MapStop[]; legs: MapLeg[]; height?: number; caption?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify([stops.map((s) => [s.lat, s.lon, s.role]), legs.map((l) => [l.mode, l.from, l.to, l.path?.length ?? 0])]);

  useEffect(() => {
    let cancelled = false;
    import("leaflet").then((L) => {
      if (cancelled || !box.current) return;
      map.current?.remove();
      const instance = L.map(box.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: false, worldCopyJump: false });
      map.current = instance;
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19, className: "temt-basemap",
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
      }).addTo(instance);
      // Wheel zoom only after the map is clicked, so scrolling the page never gets stuck on the map.
      instance.on("click", () => instance.scrollWheelZoom.enable());
      instance.on("mouseout", () => instance.scrollWheelZoom.disable());
      const css = getComputedStyle(document.documentElement);
      const bounds: [number, number][] = [];
      for (const leg of legs) {
        const color = css.getPropertyValue(MODE_COLOR_VAR[leg.mode]).trim() || "#7a1f1f";
        const measured = leg.path && leg.path.length > 1;
        const points = leg.mode === "air" ? arc(leg.from, leg.to) : measured ? leg.path! : [leg.from, leg.to];
        const line = unwrap(points);
        L.polyline(line, { color, weight: 4, opacity: 0.9, dashArray: measured || leg.mode === "air" ? undefined : "8 8", lineCap: "round" }).addTo(instance);
        bounds.push(...line);
      }
      for (const stop of stops) {
        const fill = stop.role === "origin" ? "#1f7a45" : stop.role === "destination" ? "#9b1c1c" : "#ffffff";
        L.circleMarker([stop.lat, stop.lon], { radius: stop.role === "stop" ? 5 : 7, color: stop.role === "stop" ? "#57534e" : "#ffffff", weight: 2, fillColor: fill, fillOpacity: 1 })
          .bindTooltip(stop.label, { direction: "top", offset: [0, -6] }).addTo(instance);
        if (!bounds.length) bounds.push([stop.lat, stop.lon]);
      }
      if (bounds.length > 1) instance.fitBounds(L.latLngBounds(bounds), { padding: [24, 24], maxZoom: 10 });
      else if (bounds.length === 1) instance.setView(bounds[0]!, 8);
      else instance.setView([22.5, 79], 4);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { map.current?.remove(); map.current = null; }, []);

  if (failed) return null;
  return (
    <figure className="isolate overflow-hidden rounded-xl border border-stone-200">
      <div ref={box} style={{ height }} className="z-0 bg-stone-100" role="img" aria-label={`Map of the route: ${stops.map((stop) => stop.label).join(" to ")}`} />
      <figcaption className="flex items-start gap-1.5 border-t border-stone-200 bg-stone-50 px-3 py-2 text-[11.5px] leading-snug text-grey-600">
        <MapIcon size={13} className="mt-px shrink-0" aria-hidden="true" />
        <span>{caption ?? "Solid lines follow the rail track, sea lanes or flight path; dashed lines join the two ends of a road leg, measured on TEMT's road network of India. Click the map to zoom with the scroll wheel."}</span>
      </figcaption>
    </figure>
  );
}
