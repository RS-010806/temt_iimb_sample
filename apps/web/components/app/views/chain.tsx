"use client";

import { useRouter } from "next/navigation";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Anchor, ArrowRight, Building2, ChevronDown, Flag, LoaderCircle, MapPinned, Package, PencilLine, Plane, Plus, Save, Ship, TrainFront, Trash2, Truck, Waves } from "lucide-react";
import { calculateShipment, nearestPort, DEFAULT_CONTAINER_VESSEL_ID, DEFAULT_VESSEL_ID, HUB_TYPES, IWW_VESSELS, MODE_LABELS, ROAD_CLASSES, type HubInput, type HubTypeId, type LegInput, type RoadClassId, type RoadFuel, type TransportMode } from "@temt/calculator";
import { buildRecord } from "@/lib/builders";
import { emissions, emissionsText, fmt, formatDate, todayIso } from "@/lib/format";
import { MODE_PLACE_KINDS, compactLabel, stationPlace, estimateDistance, hasCoords, measureDistance, nearestAirport, nearestTerminal, placeFitsMode, portPlace, type DistanceEstimate, type Place, type PlaceKind } from "@/lib/places";
import { loadStations, nearestStation } from "@/lib/rail";
import { type LegMeta, type PaidBy, type ShipmentRecord } from "@/lib/records";
import { actions, getState, useSettings, useStore } from "@/lib/store";
import { PlaceInput } from "../place-input";
import { VesselPicker } from "../vessel-picker";
import { RouteMap, type MapLeg, type MapStop } from "../route-map";
import { CalcTabs } from "../calc-tabs";
import { saveOrAsk } from "../guest";
import { StageBar } from "../charts";
import { CalculationBasis, DISTANCE_LABELS } from "../basis";
import { Field, Modal, NumberInput, PageHeader, Segmented, Select, Toggle, cx, useToast } from "../../ui";

/**
 * A transport chain is a list of stops; each pair of neighbouring stops is joined by one leg with its own mode,
 * distance and vehicle (ISO 14083 transport chain elements), and cargo handling at a stop is a hub operation.
 */
type Handling = HubTypeId | "none";
interface Stop {
  id: number;
  place?: Place;
  /** TEMT filled the place in (nearest station, port or airport); choosing a place replaces it. */
  auto?: boolean;
  /** A transfer stop from an example, which TEMT fills in from the route until the user picks a place. */
  suggest?: boolean;
  handling: Handling;
  /** The user chose the handling; until then it follows the modes on either side. */
  handlingEdited?: boolean;
}
interface ChainLeg {
  id: number;
  mode: TransportMode;
  source: "route" | "manual";
  manualKm?: number;
  vehicleClass: RoadClassId;
  fuel: Exclude<RoadFuel, "electric">;
  courierLeg?: "first" | "mid" | "last";
  airService: "unknown" | "belly" | "freighter";
  seaBasis: "lane" | "vessel";
  /** Set once the user picks a lane; until then it follows the route. */
  tradeLane?: string;
  tonnesPerTeu: number;
  vesselId: string;
  iwwVesselId: string;
}
type Estimate = DistanceEstimate | "loading" | undefined;

/** The engine accepts up to 12 legs per shipment. */
const MAX_LEGS = 12;
let counter = 0;
const uid = () => (counter += 1);
const newLeg = (mode: TransportMode, patch: Partial<ChainLeg> = {}): ChainLeg => ({ id: uid(), mode, source: "route", vehicleClass: "gvw-30-50", fuel: "diesel", airService: "unknown", seaBasis: "vessel", tonnesPerTeu: 10, vesselId: DEFAULT_VESSEL_ID, iwwVesselId: "mv-85-110", ...patch });
const newStop = (patch: Partial<Stop> = {}): Stop => ({ id: uid(), handling: "transshipment", ...patch });
const transfer = () => newStop({ suggest: true });

const EXAMPLES: { id: string; label: string; description: string; modes: TransportMode[]; build: () => { stops: Stop[]; legs: ChainLeg[] } }[] = [
  { id: "blank", label: "Origin to destination", description: "Build your own: any mode on each leg, and stops wherever you need them", modes: ["road"],
    build: () => ({ stops: [newStop(), newStop()], legs: [newLeg("road")] }) },
  { id: "rail", label: "Rail intermodal", description: "Truck to the station, rail, truck to the destination", modes: ["road", "rail", "road"],
    build: () => ({ stops: [newStop(), transfer(), transfer(), newStop()], legs: [newLeg("road"), newLeg("rail"), newLeg("road")] }) },
  { id: "export", label: "Export via port", description: "Trailer to the gateway port, then container ship", modes: ["road", "sea"],
    build: () => ({ stops: [newStop(), transfer(), newStop()], legs: [newLeg("road", { vehicleClass: "trailer-30-60" }), newLeg("sea")] }) },
  { id: "coastal", label: "Coastal shipping", description: "Road to a port, coastal vessel, road from the port", modes: ["road", "sea", "road"],
    build: () => ({ stops: [newStop(), transfer(), transfer(), newStop()], legs: [newLeg("road", { vehicleClass: "trailer-30-60" }), newLeg("sea"), newLeg("road", { vehicleClass: "trailer-30-60" })] }) },
  { id: "air", label: "Air express", description: "Pickup, flight between airports, delivery", modes: ["road", "air", "road"],
    build: () => ({ stops: [newStop(), transfer(), transfer(), newStop()], legs: [newLeg("road", { vehicleClass: "gvw-3.5" }), newLeg("air"), newLeg("road", { vehicleClass: "gvw-3.5" })] }) },
  { id: "courier", label: "Courier / PTL", description: "First mile, hub, line haul, hub, last mile", modes: ["road", "road", "road"],
    build: () => ({ stops: [newStop(), transfer(), transfer(), newStop()], legs: [newLeg("road", { vehicleClass: "gvw-3.5", source: "manual", manualKm: 25, courierLeg: "first" }), newLeg("road", { vehicleClass: "gvw-20-30", courierLeg: "mid" }), newLeg("road", { vehicleClass: "gvw-3.5", source: "manual", manualKm: 25, courierLeg: "last" })] }) },
];

const MODE_ICON: Record<TransportMode, typeof Truck> = { road: Truck, rail: TrainFront, air: Plane, sea: Ship, iww: Waves };
const MODE_SHORT: Record<TransportMode, string> = { road: "Road", rail: "Rail", air: "Air", sea: "Sea", iww: "Waterway" };
const HANDLING: { value: Handling; label: string }[] = [
  { value: "container-terminal", label: "Container terminal (rail or port)" },
  { value: "transshipment", label: "Cross-dock or transfer hub" },
  { value: "storage-transshipment", label: "Stored, then transferred" },
  { value: "warehouse", label: "Warehouse storage" },
  { value: "liquid-bulk", label: "Liquid bulk terminal" },
  { value: "none", label: "No handling: cargo stays on board" },
];
const COURIER_LEG = { first: "Courier first mile", mid: "Courier line haul", last: "Courier last mile" } as const;

/** Handling TEMT suggests from the modes either side of a stop: a container terminal where rail or sea meets, otherwise a transfer hub. */
const suggestedHandling = (before?: TransportMode, after?: TransportMode): Handling => ([before, after].some((mode) => mode === "rail" || mode === "sea") ? "container-terminal" : "transshipment");
/** Trucks also start and end at airports, stations, ports and waterway terminals: a road-only stop can be any place, cities first. */
const ROAD_STOP_KINDS: PlaceKind[] = [...MODE_PLACE_KINDS.road, "airport", "station", "port", "terminal"];
/** Any stop can be any place, so the user enters the exact place; the kinds its legs use most (a station next to rail, an airport next to air) are listed first. */
const kindsFor = (modes: TransportMode[]): PlaceKind[] => { const needed = [...new Set(modes.filter((mode) => mode !== "road").flatMap((mode) => MODE_PLACE_KINDS[mode]))]; return [...needed, ...ROAD_STOP_KINDS.filter((kind) => !needed.includes(kind))]; };
const PLACE_WORD: Partial<Record<PlaceKind, string>> = { airport: "an airport", port: "a port", station: "a railway station", terminal: "a waterway terminal" };
const placeholderFor = (modes: TransportMode[]) => { const first = kindsFor(modes)[0]; return first === "station" ? "Station, city or PIN code" : first === "airport" ? "Airport, city or PIN code" : first === "port" ? "Port, city or PIN code" : first === "terminal" ? "Waterway terminal, city or PIN code" : "City, PIN code, airport or station"; };
const stopName = (index: number, count: number) => (index === 0 ? "Origin" : index === count - 1 ? "Destination" : `Stop ${index}`);
const placeKey = (place?: Place) => (hasCoords(place) ? `${place.kind}:${place.code ?? ""}:${place.lat.toFixed(4)},${place.lon.toFixed(4)}` : "");
const shortLabel = (place?: Place) => compactLabel(place);

/** Where a transfer stop most likely is: the nearest port, major airport or well-connected station to the anchor, else the anchor city. */
async function suggestPlace(anchor: Place & { lat: number; lon: number }, modes: TransportMode[]): Promise<Place> {
  const abroad = !!anchor.country && anchor.country !== "IN";
  if (modes.includes("sea")) return portPlace(nearestPort(anchor, abroad ? undefined : "IN").id) ?? anchor;
  if (modes.includes("air")) return nearestAirport(anchor, !abroad);
  if (modes.includes("iww") && !abroad) return nearestTerminal(anchor);
  if (modes.includes("rail") && !abroad) {
    const station = nearestStation(await loadStations(), anchor);
    return stationPlace(station);
  }
  return { ...anchor, label: shortLabel(anchor).replace(/ \([A-Z0-9]{3,5}\)$/, "") };
}

/** Distance for every leg from its two stops: rail over the Indian Railways network (loaded on demand), other modes estimated. */
function useLegEstimates(stops: Stop[], legs: ChainLeg[]): Estimate[] {
  const [rail, setRail] = useState<Record<string, DistanceEstimate | null>>({});
  const keys = legs.map((_, i) => { const a = placeKey(stops[i]?.place), b = placeKey(stops[i + 1]?.place); return a && b ? `${a}>${b}` : ""; });
  const measured = (mode: ChainLeg["mode"]) => mode === "rail" || mode === "sea";
  const pending = legs.map((leg, i) => (measured(leg.mode) && keys[i] && !(`${leg.mode}:${keys[i]}` in rail) ? `${leg.mode}:${keys[i]}` : "")).filter(Boolean).join("|");
  useEffect(() => {
    if (!pending) return;
    let cancelled = false;
    legs.forEach((leg, i) => {
      const key = keys[i] ? `${leg.mode}:${keys[i]}` : "";
      if (!measured(leg.mode) || !key || key in rail) return;
      measureDistance(leg.mode as "rail" | "sea", stops[i]!.place, stops[i + 1]!.place)
        .then((estimate) => { if (!cancelled) setRail((current) => ({ ...current, [key]: estimate ?? null })); }, () => { if (!cancelled) setRail((current) => ({ ...current, [key]: null })); });
    });
    return () => { cancelled = true; };
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps
  return legs.map((leg, i) => {
    const key = keys[i];
    if (!key) return undefined;
    const from = stops[i]!.place, to = stops[i + 1]!.place;
    if (!measured(leg.mode)) return estimateDistance(leg.mode, from, to);
    const stored = `${leg.mode}:${key}`;
    return stored in rail ? rail[stored] ?? estimateDistance(leg.mode, from, to) : "loading";
  });
}

/** Route ribbon: every stop and leg, with a button on each leg to add a stop there (not on a fixed route). */
function RouteDiagram({ stops, legs, kms, kgs, handling, canAdd, fixed, onAdd }: { stops: Stop[]; legs: ChainLeg[]; kms: (number | undefined)[]; kgs: (number | undefined)[]; handling: Handling[]; canAdd: boolean; fixed: boolean; onAdd: (leg: number) => void }) {
  const count = stops.length;
  return (
    <div className="overflow-x-auto rounded-2xl bg-gradient-to-br from-maroon-950 via-maroon-900 to-maroon-800 px-5 pb-5 pt-6" data-tour="chain-canvas">
      <ol className="flex w-full min-w-max items-start" aria-label="Route">
        {stops.map((stop, i) => {
          const edge = i === 0 || i === count - 1;
          const Icon = i === 0 ? Building2 : i === count - 1 ? Flag : stop.place?.kind === "station" ? TrainFront : stop.place?.kind === "port" ? Anchor : stop.place?.kind === "airport" ? Plane : Package;
          const leg = legs[i];
          const LegIcon = leg ? MODE_ICON[leg.mode] : Truck;
          return (
            <Fragment key={stop.id}>
              <li className="flex w-24 shrink-0 flex-col items-center text-center">
                <span className={cx("grid h-12 w-12 place-items-center rounded-full border-2 bg-maroon-950 text-white shadow-lg", edge ? "border-white" : handling[i] !== "none" ? "border-sand" : "border-maroon-300")}><Icon size={edge ? 20 : 18} aria-hidden="true" /></span>
                <span className="mt-2 text-[10.5px] font-semibold uppercase tracking-wider text-maroon-200">{stopName(i, count)}</span>
                <span className="line-clamp-2 text-[12px] font-semibold text-white">{shortLabel(stop.place) || "Not chosen"}</span>
                {!edge && handling[i] !== "none" && <span className="mt-0.5 text-[10.5px] leading-tight text-sand">{HUB_TYPES[handling[i] as HubTypeId].label}</span>}
              </li>
              {leg && (
                <li className="relative flex min-w-[120px] flex-1 flex-col items-center pt-[23px]">
                  <span className="chain-flow h-0.5 w-full" style={{ ["--flow" as string]: `var(--mode-${leg.mode})` }} aria-hidden="true" />
                  {!fixed && <button type="button" onClick={() => onAdd(i)} disabled={!canAdd} title={canAdd ? "Add a stop on this leg" : `A chain can have up to ${MAX_LEGS} legs`}
                    className="absolute left-1/2 top-[13px] grid h-[22px] w-[22px] -translate-x-1/2 place-items-center rounded-full border border-white/40 bg-maroon-900 text-white transition hover:scale-110 hover:border-white hover:bg-maroon-700 disabled:opacity-30"
                    aria-label={`Add a stop between ${shortLabel(stops[i]?.place) || stopName(i, count)} and ${shortLabel(stops[i + 1]?.place) || stopName(i + 1, count)}`}>
                    <Plus size={13} aria-hidden="true" />
                  </button>}
                  <span className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white"><LegIcon size={12} aria-hidden="true" />{MODE_SHORT[leg.mode]}{kms[i] ? ` · ${fmt(kms[i]!, 0)} km` : ""}</span>
                  {kgs[i] !== undefined && <span className="num mt-1 text-[11px] text-maroon-200">{emissionsText(kgs[i]!)}</span>}
                </li>
              )}
            </Fragment>
          );
        })}
      </ol>
    </div>
  );
}

function AddStopButton({ onClick, disabled, children }: { onClick: () => void; disabled: boolean; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={disabled ? `A chain can have up to ${MAX_LEGS} legs` : undefined}
      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-stone-300 py-2 text-[13px] font-semibold text-maroon-700 transition hover:border-maroon-400 hover:bg-maroon-50 disabled:cursor-not-allowed disabled:opacity-50">
      <Plus size={15} aria-hidden="true" /> {children}
    </button>
  );
}

export function ChainView() {
  const settings = useSettings();
  const shipments = useStore((state) => state.shipments);
  const toast = useToast();
  const router = useRouter();
  const [example, setExample] = useState("blank");
  const [stops, setStops] = useState<Stop[]>(() => EXAMPLES[0]!.build().stops);
  const [legs, setLegs] = useState<ChainLeg[]>(() => EXAMPLES[0]!.build().legs);
  const [weight, setWeight] = useState<number | undefined>(24);
  const [weightUnit, setWeightUnit] = useState<"ton" | "kg">("ton");
  const [refrigerated, setRefrigerated] = useState(false);
  const [details, setDetails] = useState({ ref: "", date: todayIso(), businessUnit: settings.businessUnits[0] ?? "Operations", commodity: "General cargo", paidBy: "company" as PaidBy });
  const [showMore, setShowMore] = useState(false);
  const [missing, setMissing] = useState({ ref: false, date: false });
  const [editing, setEditing] = useState<ShipmentRecord | null>(null);
  const [duplicate, setDuplicate] = useState<{ existing: ShipmentRecord; record: ShipmentRecord } | null>(null);
  const [focusStop, setFocusStop] = useState<number | null>(null);

  // Open a saved chain for editing.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("edit");
    const record = id ? getState().shipments.find((item) => item.id === id) : undefined;
    if (!record) return;
    setEditing(record);
    setExample("custom");
    const places = [record.origin, ...record.input.legs.slice(0, -1).map((_, i) => record.legMeta[i]?.to ?? record.legMeta[i + 1]?.from), record.destination];
    // Hubs are labelled with their stop's place; match them back to the stops.
    const hubs = [...(record.input.hubs ?? [])];
    const intermediate = places.length - 2;
    setStops(places.map((place, i) => {
      if (i === 0 || i === places.length - 1) return newStop({ place });
      const at = hubs.findIndex((hub) => !!place && !!hub.label?.startsWith(place.label));
      const hub = at >= 0 ? hubs.splice(at, 1)[0] : hubs.length === intermediate ? hubs[i - 1] : undefined;
      return newStop({ place, handling: hub?.type ?? "none", handlingEdited: true });
    }));
    setLegs(record.input.legs.map((item, i) => newLeg(item.mode, {
      source: (record.legMeta[i]?.distanceMethod ?? "user") === "user" ? "manual" : "route", manualKm: item.distanceKm,
      vehicleClass: item.vehicleClass ?? "gvw-30-50", fuel: item.fuel === "petrol" || item.fuel === "cng" ? item.fuel : "diesel", courierLeg: item.courierLeg,
      // Shipments saved by trade lane open as a container ship: TEMT now measures sea legs by vessel type and size.
      airService: item.airService ?? "unknown", seaBasis: "vessel", tonnesPerTeu: item.tonnesPerTeu ?? 10,
      vesselId: item.vesselId ?? (item.seaBasis === "lane" ? DEFAULT_CONTAINER_VESSEL_ID : DEFAULT_VESSEL_ID), iwwVesselId: item.iwwVesselId ?? "mv-85-110",
    })));
    setWeight(record.input.legs[0]?.tonnes);
    setRefrigerated(record.input.legs.some((item) => item.refrigerated));
    setDetails({ ref: record.ref, date: record.date, businessUnit: record.businessUnit, commodity: record.commodity, paidBy: record.paidBy });
  }, []);

  // Fill an example's transfer stops from the route until the user picks a place.
  const origin = stops[0]?.place, destination = stops[stops.length - 1]?.place;
  const modeKey = legs.map((item) => item.mode).join();
  const suggestKey = stops.map((stop) => (stop.suggest && (!stop.place || stop.auto) ? "1" : "0")).join("");
  useEffect(() => {
    if (!suggestKey.includes("1") || (!hasCoords(origin) && !hasCoords(destination))) return;
    let cancelled = false;
    void Promise.all(stops.map(async (stop, i) => {
      if (!stop.suggest || (stop.place && !stop.auto)) return undefined;
      const anchor = i <= (stops.length - 1) / 2 ? origin : destination;
      if (!hasCoords(anchor)) return undefined;
      const place = await suggestPlace(anchor, [legs[i - 1]?.mode, legs[i]?.mode].filter(Boolean) as TransportMode[]).catch(() => undefined);
      return place && placeKey(place) !== placeKey(stop.place) ? [stop.id, place] as const : undefined;
    })).then((found) => {
      const byId = new Map(found.filter((item) => !!item));
      if (cancelled || !byId.size) return;
      setStops((current) => current.map((stop) => (byId.has(stop.id) && stop.suggest && (!stop.place || stop.auto) ? { ...stop, place: byId.get(stop.id), auto: true } : stop)));
    });
    return () => { cancelled = true; };
  }, [placeKey(origin), placeKey(destination), modeKey, suggestKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Put the cursor in a stop that was just added.
  useEffect(() => {
    if (focusStop === null) return;
    const input = document.getElementById(`stop-${focusStop}`);
    input?.scrollIntoView({ block: "center", behavior: "smooth" });
    input?.focus({ preventScroll: true });
    setFocusStop(null);
  }, [focusStop]);

  const estimates = useLegEstimates(stops, legs);
  const chainMap = useMemo(() => {
    const at = stops.map((stop) => (stop.place && hasCoords(stop.place) ? { lat: stop.place.lat, lon: stop.place.lon } : undefined));
    const mapStops: MapStop[] = stops.flatMap((stop, i) => (at[i] ? [{ ...at[i]!, label: stop.place!.label, role: i === 0 ? "origin" as const : i === stops.length - 1 ? "destination" as const : "stop" as const }] : []));
    if (mapStops.length < 2) return undefined;
    const mapLegs: MapLeg[] = legs.flatMap((item, i) => {
      const from = at[i], to = at[i + 1], estimate = estimates[i];
      return from && to ? [{ mode: item.mode, from, to, path: item.source === "route" && typeof estimate === "object" ? estimate.path : undefined }] : [];
    });
    return { stops: mapStops, legs: mapLegs };
  }, [stops, legs, estimates]);
  const handling = stops.map((stop, i) => (i === 0 || i === stops.length - 1 ? "none" : stop.handlingEdited ? stop.handling : suggestedHandling(legs[i - 1]?.mode, legs[i]?.mode)));
  const kms = legs.map((item, i) => { const estimate = estimates[i]; return item.source === "manual" ? item.manualKm : typeof estimate === "object" ? Math.max(1, Math.round(estimate.km)) : undefined; });
  const tonnes = weight === undefined ? undefined : weightUnit === "kg" ? weight / 1000 : weight;
  const canAdd = legs.length < MAX_LEGS;
  // A template ("Rail intermodal", "Export via port"…) is a fixed route: its modes and stops stay as set, and only
  // the places, vehicles and distances are chosen. "Origin to destination" (and a saved chain opened for editing) is
  // built freely.
  const template = EXAMPLES.find((item) => item.id === example && item.id !== "blank");
  const fixed = !!template;

  const setLeg = (index: number, patch: Partial<ChainLeg>) => setLegs((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const setStop = (index: number, patch: Partial<Stop>) => setStops((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const applyExample = (id: string) => {
    const found = EXAMPLES.find((item) => item.id === id);
    // A chain built from a fixed route is already your own: keep it.
    if (!found || id === example || (id === "blank" && example === "custom")) return;
    const next = found.build();
    next.stops[0]!.place = origin;
    next.stops[next.stops.length - 1]!.place = destination;
    // Switching replaces the stops in between; offer to undo if any of them were chosen by hand.
    const previous = { stops, legs, example };
    if (stops.slice(1, -1).some((stop) => stop.place && !stop.auto)) toast({ tone: "info", message: `Switched to ${found.label}. Your stops in between were replaced.`, action: { label: "Undo", onClick: () => { setStops(previous.stops); setLegs(previous.legs); setExample(previous.example); } } });
    setStops(next.stops);
    setLegs(next.legs);
    setExample(id);
  };
  /** Keep the stops and legs of a fixed route, and build freely from there. */
  const buildOwn = () => {
    setExample("custom");
    toast({ tone: "info", message: `You can now change the modes and add or remove stops. The ${template?.label ?? "template"} stops you chose are kept.` });
  };
  /** Split a leg with a new stop: both halves keep the leg's mode and vehicle, and distances are recalculated. */
  const addStop = (legIndex: number) => {
    if (!canAdd || fixed) return;
    const split = legs[legIndex]!;
    const stop = newStop();
    setStops((current) => [...current.slice(0, legIndex + 1), stop, ...current.slice(legIndex + 1)]);
    setLegs((current) => [...current.slice(0, legIndex), { ...split, source: "route", manualKm: undefined }, newLeg(split.mode, { vehicleClass: split.vehicleClass, fuel: split.fuel, airService: split.airService, seaBasis: split.seaBasis, vesselId: split.vesselId, iwwVesselId: split.iwwVesselId }), ...current.slice(legIndex + 1)]);
    setExample("custom");
    setFocusStop(stop.id);
  };
  /** Remove a stop and join its two legs, keeping the main-haul mode. */
  const removeStop = (index: number) => {
    if (fixed || index === 0 || index === stops.length - 1) return;
    const before = legs[index - 1]!, after = legs[index]!;
    const keep = before.mode === "road" && after.mode !== "road" ? after : before;
    setStops((current) => current.filter((_, i) => i !== index));
    setLegs((current) => [...current.slice(0, index - 1), { ...keep, source: "route", manualKm: undefined }, ...current.slice(index + 1)]);
    setExample("custom");
  };

  // Calculate the whole chain.
  let error: string | undefined;
  let calculation: { result: ReturnType<typeof calculateShipment>; inputs: LegInput[]; hubs: HubInput[]; legMeta: LegMeta[] } | undefined;
  // A stop can be any place. When a rail, sea, air or waterway leg starts or ends somewhere other than a station,
  // port, airport or terminal, the leg is measured from that place (rail and sea from the nearest station or port).
  const MEASURED_FROM: Partial<Record<TransportMode, string>> = { rail: "the nearest railway station", sea: "the nearest port", air: "this place", iww: "this place" };
  const misfits = legs.map((item, i) => {
    const off = [i, i + 1].filter((at) => !placeFitsMode(stops[at]?.place, item.mode));
    return off.length ? `${off.map((at) => stopName(at, stops.length)).join(" and ")} ${off.length > 1 ? "are not" : "is not"} ${PLACE_WORD[MODE_PLACE_KINDS[item.mode][0]!]}: TEMT measures this ${MODE_LABELS[item.mode].toLowerCase()} leg from ${MEASURED_FROM[item.mode]}. Choose the exact ${MODE_PLACE_KINDS[item.mode][0]} if you know it.` : undefined;
  });
  const waiting = legs.findIndex((item, i) => item.source === "route" && estimates[i] === "loading");
  const gap = legs.findIndex((_, i) => !kms[i]);
  if (!tonnes) error = "Enter the cargo weight.";
  else if (waiting >= 0) error = `Finding the rail route for leg ${waiting + 1}…`;
  else if (gap >= 0) error = `Leg ${gap + 1} needs a distance: choose both of its stops, or enter the distance manually.`;
  else {
    const inputs: LegInput[] = legs.map((item, i) => {
      const from = stops[i]?.place, to = stops[i + 1]?.place;
      const base: LegInput = { mode: item.mode, tonnes, distanceKm: kms[i] };
      if (item.mode === "road") return { ...base, vehicleClass: item.vehicleClass, fuel: item.fuel, refrigerated, courierLeg: item.courierLeg };
      if (item.mode === "air") return { ...base, airService: item.airService, airScope: from?.country && to?.country && (from.country !== "IN" || to.country !== "IN") ? "international" : "domestic" };
      if (item.mode === "sea") return { ...base, seaBasis: "vessel", vesselId: item.vesselId };
      if (item.mode === "iww") return { ...base, iwwVesselId: item.iwwVesselId };
      return base;
    });
    const hubs: HubInput[] = stops.flatMap((stop, i) => {
      const type = handling[i]!;
      if (type === "none") return [];
      const perTeu = [legs[i - 1], legs[i]].find((item) => item?.mode === "sea")?.tonnesPerTeu ?? 20;
      return [{ type, condition: refrigerated ? "mixed" : "ambient", tonnes, containers: HUB_TYPES[type].unit === "container" ? Math.max(1, Math.ceil(tonnes / perTeu)) : undefined, label: stop.place ? `${shortLabel(stop.place)} ${HUB_TYPES[type].label.toLowerCase()}` : HUB_TYPES[type].label }];
    });
    const legMeta: LegMeta[] = legs.map((item, i) => { const estimate = estimates[i]; return { from: stops[i]?.place, to: stops[i + 1]?.place, distanceMethod: item.source === "manual" || typeof estimate !== "object" ? "user" : estimate.method }; });
    try { calculation = { result: calculateShipment({ legs: inputs, hubs }, settings.factorSet), inputs, hubs, legMeta }; } catch (failure) { error = failure instanceof Error ? failure.message : "Calculation failed."; }
  }
  const result = calculation?.result;
  const headline = result ? emissions(result.wtwKg) : null;

  const commit = (record: ShipmentRecord, replace?: ShipmentRecord) => saveOrAsk(() => {
    if (replace) {
      actions.updateShipment(replace.id, { ...record, id: replace.id, createdAt: replace.createdAt, source: replace.source });
      toast({ tone: "ok", message: `Updated ${record.ref}: ${emissionsText(result!.wtwKg)}.`, action: { label: "View", onClick: () => router.push("/app/shipments/") } });
      if (editing) router.push("/app/shipments/");
      return;
    }
    actions.addShipments([record]);
    toast({ tone: "ok", message: `Saved ${record.ref}: ${emissionsText(result!.wtwKg)}.`, action: { label: "View", onClick: () => router.push("/app/shipments/") } });
  }, `shipment ${record.ref}`);
  const save = () => {
    if (!calculation) return;
    if (!origin || !destination) { toast({ tone: "warn", message: "Choose the origin and destination to save this chain." }); return; }
    // The transport document number and dispatch date are what make a saved shipment traceable.
    const gaps = { ref: !details.ref.trim(), date: !details.date };
    if (gaps.ref || gaps.date) {
      setMissing(gaps);
      requestAnimationFrame(() => { const field = document.getElementById(gaps.ref ? "chain-reference" : "chain-date"); field?.scrollIntoView({ block: "center" }); field?.focus({ preventScroll: true }); });
      return;
    }
    const courier = example === "courier" && legs.every((item) => item.courierLeg);
    const record = buildRecord({ ...details, ref: details.ref.trim(), origin, destination, kind: courier ? "courier" : legs.length === 1 ? "single" : "chain", legs: calculation.inputs, legMeta: calculation.legMeta, hubs: calculation.hubs, source: "chain", notes: EXAMPLES.find((item) => item.id === example && item.id !== "blank")?.label });
    if (editing) { commit(record, editing); return; }
    const existing = shipments.find((item) => item.ref.trim().toLowerCase() === record.ref.toLowerCase());
    if (existing) { setDuplicate({ existing, record }); return; }
    commit(record);
  };

  const between = stops.length - 2;
  return (
    <div>
      {!editing && <CalcTabs />}
      <PageHeader eyebrow={editing ? `Editing ${editing.ref}` : "Transport chain"} title="Shipments with several stops"
        description="Add a stop wherever the cargo changes vehicle or mode, such as a rail terminal, port, airport or hub. Each leg between two stops has its own mode and distance, and handling at the stops counts too, as ISO 14083 requires." />

      {!editing && (
        <section className="card card-pad mb-5" aria-labelledby="start-from">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 id="start-from" className="text-[15px] font-bold">Start from</h2>
            <p className="text-[13px] text-grey-600">A fixed route, or <strong className="font-semibold text-ink">Origin to destination</strong> to build your own.</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Start from">
            {EXAMPLES.map((item) => (
              <button key={item.id} type="button" role="radio" aria-checked={example === item.id || (item.id === "blank" && example === "custom")} onClick={() => applyExample(item.id)}
                className={cx("flex flex-col gap-1.5 rounded-xl border px-3.5 py-3 text-left transition", example === item.id || (item.id === "blank" && example === "custom") ? "border-maroon-600 bg-maroon-50 shadow-[inset_0_0_0_1px_var(--color-maroon-600)]" : "border-stone-200 bg-white hover:border-maroon-300")}>
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-bold text-ink">{item.label}</span>
                  <span className="flex items-center gap-0.5 text-grey-500" aria-hidden="true">
                    {item.modes.map((mode, i) => { const Icon = MODE_ICON[mode]; return <Fragment key={i}>{i > 0 && <ArrowRight size={11} />}<Icon size={14} style={{ color: `var(--mode-${mode})` }} /></Fragment>; })}
                  </span>
                </span>
                <span className="hidden text-[12.5px] leading-snug text-grey-600 sm:block">{item.description}</span>
              </button>
            ))}
          </div>
          <p className="mt-3 text-[12.5px] leading-relaxed text-grey-600">Each fixed route keeps its modes and stops: you choose the places, vehicles and distances. For any other chain, choose <strong className="font-semibold text-ink">Origin to destination</strong> and set the mode of every leg and add stops wherever the cargo changes vehicle or mode, up to {MAX_LEGS} legs.</p>
        </section>
      )}

      <RouteDiagram stops={stops} legs={legs} kms={kms} kgs={legs.map((_, i) => result?.legs[i]?.wtwKg)} handling={handling} canAdd={canAdd} fixed={fixed} onAdd={addStop} />
      {template ? (
        <div className="callout callout-info mt-3 flex-wrap items-center justify-between gap-x-4 gap-y-2" role="note">
          <p className="min-w-0 flex-1 text-[13px] leading-relaxed"><span className="font-semibold">{template.label} is a fixed route:</span> {template.modes.map((mode) => MODE_SHORT[mode]).join(" → ")}, with its stops set. Choose the places, vehicles and distances.</p>
          <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={buildOwn}><PencilLine size={14} aria-hidden="true" /> Change modes or stops</button>
        </div>
      ) : (
        <p className="mt-2 text-[12.5px] text-grey-600">{stops.length} stops: origin, {between === 0 ? "no stops" : between === 1 ? "1 stop" : `${between} stops`} in between and destination · {legs.length} {legs.length === 1 ? "leg" : "legs"} (up to {MAX_LEGS}). Your own route: choose each leg's mode, and use <Plus size={12} className="inline align-[-1px]" aria-label="the plus button" /> on any leg to add a stop there.</p>
      )}

      <div className="mt-5 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid gap-3">
          <section className="card card-pad grid items-start gap-4 md:grid-cols-2" aria-label="Cargo">
            <Field label="Cargo weight" htmlFor="chain-weight" hint="The same cargo travels on every leg.">
              <div className="flex gap-2">
                <div className="min-w-0 flex-1"><NumberInput id="chain-weight" value={weight} onChange={setWeight} placeholder={weightUnit === "ton" ? "e.g. 24" : "e.g. 750"} /></div>
                <Segmented ariaLabel="Weight unit" value={weightUnit} onChange={(unit) => { if (weight !== undefined && unit !== weightUnit) setWeight(unit === "kg" ? weight * 1000 : weight / 1000); setWeightUnit(unit); }} options={[{ value: "ton", label: "TON" }, { value: "kg", label: "KG" }]} />
              </div>
            </Field>
            <Field label="Temperature control" hint="Applies to the trucks, containers and handling at every stop.">
              <div className="flex min-h-[42px] items-center"><Toggle checked={refrigerated} onChange={setRefrigerated} label="Refrigerated" /></div>
            </Field>
          </section>

          {stops.map((stop, index) => {
            const edge = index === 0 || index === stops.length - 1;
            const modes = [legs[index - 1]?.mode, legs[index]?.mode].filter(Boolean) as TransportMode[];
            const item = legs[index];
            return (
              <Fragment key={stop.id}>
                <section className="card card-pad animate-rise">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <h2 className="flex items-center gap-2.5 text-[14.5px] font-bold">
                      <span className={cx("grid h-7 w-7 place-items-center rounded-full text-white", edge ? "bg-maroon-700" : "bg-maroon-500")}>{index === 0 ? <Building2 size={14} aria-hidden="true" /> : index === stops.length - 1 ? <Flag size={14} aria-hidden="true" /> : <span className="num text-[12px]">{index}</span>}</span>
                      {stopName(index, stops.length)}
                      {!edge && <span className="hidden text-[12.5px] font-normal text-grey-500 sm:inline">where the cargo changes vehicle or mode</span>}
                    </h2>
                    {!edge && !fixed && <button type="button" className="btn btn-ghost btn-sm text-grey-600" onClick={() => removeStop(index)} aria-label={`Remove stop ${index}`}><Trash2 size={15} aria-hidden="true" /> Remove</button>}
                  </div>
                  <div className={cx("grid items-start gap-3", !edge && "md:grid-cols-[minmax(0,1fr)_minmax(0,17.5rem)]")}>
                    <Field label="Place" htmlFor={`stop-${stop.id}`} hint={stop.auto ? `Suggested: the nearest ${modes.includes("sea") ? "port" : modes.includes("air") ? "major airport" : modes.includes("rail") ? "well-connected station" : "hub"} to the ${index <= (stops.length - 1) / 2 ? "origin" : "destination"}. Change it if the cargo uses another.` : undefined}>
                      <PlaceInput id={`stop-${stop.id}`} ariaLabel={stopName(index, stops.length)} value={stop.place} onChange={(place) => setStop(index, { place, auto: false, suggest: false })} kinds={kindsFor(modes)} placeholder={placeholderFor(modes)} />
                    </Field>
                    {!edge && (
                      <Field label="Handling at this stop" hint={stop.handlingEdited ? undefined : `Suggested for ${modes.map((mode) => MODE_SHORT[mode].toLowerCase()).join(" to ")}`} info="Loading, unloading and any storage here count as a hub operation under ISO 14083. TEMT uses the GLEC default for the type chosen; temperature-controlled values apply when the cargo is refrigerated.">
                        <Select ariaLabel={`Handling at stop ${index}`} value={handling[index] as Handling} onChange={(value) => setStop(index, { handling: value, handlingEdited: true })} options={HANDLING} />
                      </Field>
                    )}
                  </div>
                </section>
                {item && (
                  <LegEditor index={index} leg={item} from={stops[index]?.place} to={stops[index + 1]?.place} fromName={stopName(index, stops.length)} toName={stopName(index + 1, stops.length)} misfit={misfits[index]} estimate={estimates[index]} kg={result?.legs[index]?.wtwKg}
                    onChange={(patch) => setLeg(index, patch)} onAdd={() => addStop(index)} canAdd={canAdd} fixed={fixed} />
                )}
              </Fragment>
            );
          })}
          {chainMap && (
            <section className="card card-pad animate-rise" aria-label="Route map">
              <h2 className="mb-3 flex items-center gap-2 text-[14.5px] font-bold"><MapPinned size={16} className="text-maroon-600" aria-hidden="true" /> The chain on the map</h2>
              <RouteMap stops={chainMap.stops} legs={chainMap.legs} height={320} caption="Each leg in its mode's colour. Rail and sea legs follow the measured track and sea lanes, flights the great circle; dashed lines join the ends of road legs. Click the map to zoom with the scroll wheel." />
            </section>
          )}
        </div>

        {/* On wide screens the total and Save stay in view while the breakdown scrolls between them. */}
        <aside className="min-w-0 lg:sticky lg:top-24 lg:flex lg:max-h-[calc(100vh-7.5rem)] lg:flex-col lg:self-start" data-tour="chain-result">
          <div className="overflow-hidden rounded-[var(--radius-card)] border border-stone-200 bg-white shadow-[var(--shadow-card)] lg:flex lg:min-h-0 lg:flex-col">
            <div className="shrink-0 bg-gradient-to-br from-maroon-800 to-maroon-950 px-6 py-5 text-white">
              <p className="text-[13px] font-semibold text-maroon-100">Chain total, well-to-wheel</p>
              {headline ? <p className="mt-2 flex items-baseline gap-2"><span className="num text-[40px] font-bold leading-none">{headline.value}</span><span className="text-lg text-maroon-100">{headline.unit}</span></p>
                : <p className="mt-2 flex items-start gap-2 text-sm text-maroon-100">{waiting >= 0 && <LoaderCircle size={15} className="mt-0.5 shrink-0 animate-spin" aria-hidden="true" />}{error}</p>}
              {result && <p className="mt-2 text-[13px] text-maroon-100">{fmt(tonnes!, 2)} ton over {fmt(result.distanceKm, 0)} km · {legs.length} {legs.length === 1 ? "leg" : "legs"}, {calculation!.hubs.length} {calculation!.hubs.length === 1 ? "hub" : "hubs"}</p>}
            </div>
            {result && (
              <div className="grid gap-4 p-5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain">
                <StageBar ttw={result.ttwKg} wtt={result.wttKg} hub={result.hubKg} />
                <dl className="grid grid-cols-2 gap-2 text-[12.5px]">
                  <div className="rounded-lg bg-stone-50 p-2.5"><dt className="text-grey-600">Emission factor, chain average</dt><dd className="num mt-0.5 font-bold">{fmt(result.intensityG, 1)} g CO₂e/t-km</dd></div>
                  <div className="rounded-lg bg-stone-50 p-2.5"><dt className="text-grey-600">Intensity per ton</dt><dd className="num mt-0.5 font-bold">{fmt(result.kgPerTonne, 1)} kg CO₂e/ton</dd></div>
                </dl>
                <ul className="grid gap-2 text-[13px]" aria-label="Emissions by leg and stop">
                  {result.legs.map((item, i) => (
                    <li key={i} className="flex items-start justify-between gap-3">
                      <span className="flex min-w-0 items-start gap-2"><span className="dot mt-1.5 shrink-0" style={{ background: `var(--mode-${item.mode})` }} /><span className="min-w-0"><span className="font-semibold text-ink">Leg {i + 1} · {MODE_LABELS[item.mode]}</span><span className="block truncate text-[12px] text-grey-500">{shortLabel(stops[i]?.place) || stopName(i, stops.length)} → {shortLabel(stops[i + 1]?.place) || stopName(i + 1, stops.length)}</span></span></span>
                      <span className="num shrink-0 font-semibold">{emissionsText(item.wtwKg)}</span>
                    </li>
                  ))}
                  {result.hubs.map((hub, i) => <li key={`h${i}`} className="flex items-center justify-between gap-3 text-grey-600"><span className="flex min-w-0 items-center gap-2"><span className="dot shrink-0" style={{ background: "var(--stage-hub)" }} /><span className="min-w-0 truncate" title={hub.label}>{hub.label}</span></span><span className="num shrink-0">{emissionsText(hub.wtwKg)}</span></li>)}
                </ul>
                <CalculationBasis result={result} legMeta={calculation!.legMeta} size="sm" />
              </div>
            )}
            <div className="grid shrink-0 gap-3 border-t border-stone-200 p-4">
              <div className="grid grid-cols-2 items-start gap-2">
                <Field label="LR / RR / AWB no." htmlFor="chain-reference" required error={missing.ref ? "Enter the reference to save." : undefined}>
                  <input id="chain-reference" className="input" required aria-invalid={missing.ref} placeholder="Or B/L number" value={details.ref} onChange={(event) => { setDetails({ ...details, ref: event.target.value }); setMissing((current) => ({ ...current, ref: false })); }} />
                </Field>
                <Field label="Dispatch date" htmlFor="chain-date" required error={missing.date ? "Enter the date to save." : undefined}>
                  <input id="chain-date" className="input" type="date" required aria-invalid={missing.date} value={details.date} onChange={(event) => { setDetails({ ...details, date: event.target.value }); setMissing((current) => ({ ...current, date: false })); }} />
                </Field>
              </div>
              <button type="button" className="flex items-center gap-1.5 text-[12.5px] font-semibold text-maroon-700" onClick={() => setShowMore(!showMore)} aria-expanded={showMore}>
                <ChevronDown size={14} className={cx("transition", showMore && "rotate-180")} aria-hidden="true" /> More details (optional)
              </button>
              {showMore && (
                <div className="grid gap-2 animate-fade">
                  <Field label="Business unit"><input className="input" value={details.businessUnit} onChange={(event) => setDetails({ ...details, businessUnit: event.target.value })} /></Field>
                  <Field label="Commodity"><input className="input" value={details.commodity} onChange={(event) => setDetails({ ...details, commodity: event.target.value })} /></Field>
                </div>
              )}
              <button type="button" className="btn btn-primary" onClick={save} disabled={!result}><Save size={16} aria-hidden="true" /> {editing ? "Update chain" : "Save chain as a shipment"}</button>
            </div>
          </div>
        </aside>
      </div>

      <Modal open={!!duplicate} onClose={() => setDuplicate(null)} title={`${duplicate?.existing.ref} is already saved`} footer={duplicate && <>
        <button type="button" className="btn btn-ghost" onClick={() => setDuplicate(null)}>Cancel</button>
        <button type="button" className="btn btn-secondary" onClick={() => { commit(duplicate.record); setDuplicate(null); }}>Keep both</button>
        <button type="button" className="btn btn-primary" onClick={() => { commit(duplicate.record, duplicate.existing); setDuplicate(null); }}>Update the saved shipment</button>
      </>}>
        {duplicate && (
          <div className="grid gap-3 text-[14px] text-grey-700">
            <p>A shipment with this reference was saved on {formatDate(duplicate.existing.date)}: {duplicate.existing.origin.label} → {duplicate.existing.destination.label}.</p>
            <p>Update it with this chain, so the reference stays linked to one shipment, or keep both as separate shipments.</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

/** One leg: its mode, its distance (calculated from the stops or entered), and only the options that mode needs. */
function LegEditor({ index, leg, from, to, fromName, toName, misfit, estimate, kg, onChange, onAdd, canAdd, fixed }: { index: number; leg: ChainLeg; from?: Place; to?: Place; fromName: string; toName: string; misfit?: string; estimate: Estimate; kg?: number; onChange: (patch: Partial<ChainLeg>) => void; onAdd: () => void; canAdd: boolean; fixed: boolean }) {
  const Icon = MODE_ICON[leg.mode];
  return (
    <div className="ml-[1.375rem] border-l-2 border-dashed pl-5" style={{ borderColor: `var(--mode-${leg.mode})` }}>
      <section className="panel grid gap-4 p-4" aria-label={`Leg ${index + 1}`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="flex min-w-0 items-center gap-2 text-[13.5px] font-bold">
            <Icon size={15} aria-hidden="true" style={{ color: `var(--mode-${leg.mode})` }} />
            Leg {index + 1}
            <span className="min-w-0 truncate font-normal text-grey-600">{shortLabel(from) || fromName} → {shortLabel(to) || toName}</span>
            {leg.courierLeg && <span className="badge badge-stone font-semibold">{COURIER_LEG[leg.courierLeg]}</span>}
          </p>
          {kg !== undefined && <p className="num text-[13px] font-semibold">{emissionsText(kg)}</p>}
        </div>

        {fixed ? (
          <p className="flex items-center gap-2 text-[13px] text-grey-600"><span className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-white px-2.5 py-1 font-semibold text-ink"><Icon size={13} aria-hidden="true" style={{ color: `var(--mode-${leg.mode})` }} />{MODE_LABELS[leg.mode]}</span>Set by the route</p>
        ) : (
          <Segmented ariaLabel={`Leg ${index + 1} mode`} value={leg.mode} onChange={(mode) => onChange({ mode, courierLeg: undefined })}
            options={(Object.keys(MODE_ICON) as TransportMode[]).map((mode) => { const ModeIcon = MODE_ICON[mode]; return { value: mode, label: MODE_SHORT[mode], icon: <ModeIcon size={13} aria-hidden="true" /> }; })} />
        )}
        {misfit && <p className="text-[13px] leading-relaxed text-grey-600">{misfit}</p>}

        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="label">Distance</p>
            <Segmented size="sm" ariaLabel={`Leg ${index + 1} distance source`} value={leg.source} onChange={(source) => onChange(source === "manual" ? { source, manualKm: leg.manualKm ?? (typeof estimate === "object" ? Math.round(estimate.km) : undefined) } : { source })}
              options={[{ value: "route", label: "Calculate from stops", icon: <MapPinned size={12} aria-hidden="true" /> }, { value: "manual", label: "Enter manually", icon: <PencilLine size={12} aria-hidden="true" /> }]} />
          </div>
          {leg.source === "manual" ? (
            <div className="max-w-[260px]"><NumberInput ariaLabel={`Leg ${index + 1} distance in km`} value={leg.manualKm} onChange={(manualKm) => onChange({ manualKm })} suffix="km" placeholder="From a trip sheet or invoice" /></div>
          ) : estimate === "loading" ? (
            <p className="flex items-center gap-2 text-[13px] text-grey-600"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> Finding the {leg.mode === "sea" ? "sea" : "rail"} route…</p>
          ) : estimate ? (
            <p className="text-[13px] leading-relaxed text-grey-700"><span className="num font-bold text-ink">{fmt(Math.max(1, estimate.km), 0)} km</span> · {DISTANCE_LABELS[estimate.method]}</p>
          ) : (
            <p className="flex items-start gap-2 text-[13px] text-grey-600"><AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />Choose both stops to calculate the distance, or enter it manually.</p>
          )}
        </div>

        {leg.mode === "road" && (
          <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <Field label="Truck type"><Select ariaLabel={`Leg ${index + 1} truck type`} value={leg.vehicleClass} onChange={(vehicleClass) => onChange({ vehicleClass })} options={ROAD_CLASSES.map((road) => ({ value: road.id, label: `${road.label} (${road.gvw})` }))} /></Field>
            <Field label="Fuel"><Segmented ariaLabel={`Leg ${index + 1} fuel`} value={leg.fuel} onChange={(fuel) => onChange({ fuel })} options={[{ value: "diesel", label: "Diesel" }, { value: "cng", label: "CNG" }, { value: "petrol", label: "Petrol" }]} /></Field>
          </div>
        )}
        {leg.mode === "sea" && <VesselPicker labelPrefix={`Leg ${index + 1} `} value={leg.vesselId} onChange={(vesselId) => onChange({ seaBasis: "vessel", vesselId })} />}
        {leg.mode === "iww" && (
          <Field label="Inland vessel"><Select ariaLabel={`Leg ${index + 1} vessel`} value={leg.iwwVesselId} onChange={(iwwVesselId) => onChange({ iwwVesselId })} options={IWW_VESSELS.map((vessel) => ({ value: vessel.id, label: vessel.label }))} /></Field>
        )}
      </section>
      {fixed ? <div className="py-2" /> : <div className="py-2.5"><AddStopButton onClick={onAdd} disabled={!canAdd}>Add a stop on this leg</AddStopButton></div>}
    </div>
  );
}
