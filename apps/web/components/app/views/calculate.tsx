"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeftRight, ArrowRightLeft, BadgeCheck, Calculator, ChevronDown, Fuel, LoaderCircle, MapPinned, Package, PencilLine, Plane, Plus, Route, RotateCcw, Save, Ship, Snowflake, TrainFront, Truck, Waves, Zap } from "lucide-react";
import { calculateShipment, CEA_GRID_KG_PER_KWH, DEFAULT_VESSEL_ID, EV_CHARGING_LOSS, EV_DISTANCE_UPLIFT, EV_ENERGY_PROXY_KWH_PER_TKM, FUELS, HUB_TYPES, INDIA_DOMESTIC_AIR, INDIA_ELECTRIC_TRUCKS, INDIA_GRID_KG_PER_KWH, INTERNATIONAL_AIR, IWW_VESSELS, SOURCES, ROAD_CLASSES, ROAD_FACTORS, type FuelId, type HubInput, type LegInput, type RoadClassId, type RoadFuel, type ShipmentResult } from "@temt/calculator";
import { buildRecord, vehicleForTonnes } from "@/lib/builders";
import { emissions, emissionsText, fmt, formatDate, todayIso } from "@/lib/format";
import { MODE_PLACE_KINDS, estimateDistance, hasCoords, measureDistance, type DistanceEstimate, type Place, type PlaceKind } from "@/lib/places";
import type { LatLon } from "@temt/calculator";
import { DIRECTION_LABELS, type Direction, type LegMeta, type PaidBy, type ShipmentRecord } from "@/lib/records";
import { actions, getState, useSettings, useStore } from "@/lib/store";
import { PlaceInput } from "../place-input";
import { CalcTabs } from "../calc-tabs";
import { RouteMap, type MapLeg, type MapStop } from "../route-map";
import { Strategies } from "../strategies";
import { VesselPicker } from "../vessel-picker";
import { saveOrAsk } from "../guest";
import { saveHandoff } from "@/lib/handoff";
import { StageBar } from "../charts";
import { CalculationBasis, DISTANCE_LABELS, factorSource } from "../basis";
import { Field, Modal, NumberInput, PageHeader, Segmented, Select, Toggle, cx, useToast } from "../../ui";

type CalcMode = "road" | "courier" | "rail" | "air" | "sea" | "iww";
type Method = "distance" | "fuel";
type DistanceSource = "route" | "manual";
type WeightUnit = "ton" | "kg";
type FuelUnit = "l" | "kg" | "t" | "kWh";

const MODES: { id: CalcMode; label: string; icon: typeof Truck; hint: string }[] = [
  { id: "road", label: "Road", icon: Truck, hint: "Full truckload, own or hired trucks, electric vehicles" },
  { id: "courier", label: "Courier / PTL", icon: Package, hint: "Express and part-truckload through carrier hubs" },
  { id: "rail", label: "Rail", icon: TrainFront, hint: "Indian Railways freight, station to station" },
  { id: "air", label: "Air", icon: Plane, hint: "Domestic and international air cargo" },
  { id: "sea", label: "Sea", icon: Ship, hint: "Coastal and international, container or bulk" },
  { id: "iww", label: "Inland waterway", icon: Waves, hint: "Barges and inland vessels" },
];

/** Fuels and the units they are usually recorded in, per mode, for the fuel-based method. */
const FUEL_OPTIONS: Record<Exclude<CalcMode, "courier">, { id: FuelId; label: string; units: FuelUnit[] }[]> = {
  road: [{ id: "diesel", label: "Diesel", units: ["l", "kg"] }, { id: "petrol", label: "Petrol", units: ["l", "kg"] }, { id: "cng", label: "CNG", units: ["kg"] }, { id: "electricity", label: "Electricity", units: ["kWh"] }],
  rail: [{ id: "diesel", label: "Diesel locomotive", units: ["l", "kg"] }, { id: "electricity", label: "Electric locomotive", units: ["kWh"] }],
  air: [{ id: "jet", label: "Jet fuel (ATF)", units: ["l", "kg", "t"] }],
  sea: [{ id: "vlsfo", label: "Fuel oil (VLSFO)", units: ["t", "kg"] }, { id: "mgo", label: "Marine gas oil", units: ["t", "kg"] }, { id: "lng-marine", label: "LNG", units: ["t", "kg"] }],
  iww: [{ id: "diesel", label: "Diesel", units: ["l", "kg"] }, { id: "mgo", label: "Marine gas oil", units: ["t", "kg"] }],
};
const UNIT_LABEL: Record<FuelUnit, string> = { l: "Litres", kg: "kg", t: "Tonnes", kWh: "kWh" };

/** Transport document numbers by mode, so the reference matches the paperwork. */
const REFERENCE: Record<CalcMode, { label: string; placeholder: string }> = {
  road: { label: "LR number", placeholder: "Lorry receipt, e.g. LR-20481" },
  courier: { label: "AWB or docket number", placeholder: "e.g. 7845 1203 9921" },
  rail: { label: "RR number", placeholder: "Railway receipt, e.g. RR-112093" },
  air: { label: "AWB number", placeholder: "Air waybill, e.g. 098-12345675" },
  sea: { label: "Bill of lading number", placeholder: "e.g. MAEU 213456789" },
  iww: { label: "Consignment note number", placeholder: "e.g. CN-4402" },
};

/** Each mode searches only the places freight can use for it: airports for air, ports for sea, stations for rail, waterway terminals for inland waterways. */
const PLACE: Record<CalcMode, { kinds: PlaceKind[]; placeholder: string }> = {
  road: { kinds: MODE_PLACE_KINDS.road, placeholder: "City, town or 6-digit PIN code" },
  courier: { kinds: MODE_PLACE_KINDS.courier, placeholder: "City, town or 6-digit PIN code" },
  rail: { kinds: MODE_PLACE_KINDS.rail, placeholder: "Station name or code, e.g. NDLS or Howrah" },
  air: { kinds: MODE_PLACE_KINDS.air, placeholder: "Airport name, city or code, e.g. BOM" },
  sea: { kinds: MODE_PLACE_KINDS.sea, placeholder: "Port name or city, e.g. Nhava Sheva" },
  iww: { kinds: MODE_PLACE_KINDS.iww, placeholder: "Waterway terminal, e.g. Patna or Pandu" },
};

interface Form {
  method: Method;
  mode: CalcMode;
  origin?: Place;
  destination?: Place;
  distanceSource: DistanceSource;
  manualKm?: number;
  distanceBasis: "shortest" | "actual";
  weight?: number;
  weightUnit: WeightUnit;
  vehicleClass: RoadClassId;
  vehicleAuto: boolean;
  roadFuel: RoadFuel;
  refrigerated: boolean;
  fuelId: FuelId;
  fuelQuantity?: number;
  fuelUnit: FuelUnit;
  sharePercent?: number;
  gridFactor?: number;
  firstMileKm?: number;
  lastMileKm?: number;
  /** Courier and part-truckload: the carrier's hubs, when known. Without them the first- and last-mile distances are entered. */
  originHub?: Place;
  destinationHub?: Place;
  firstSource: DistanceSource;
  lastSource: DistanceSource;
  firstVehicle: RoadClassId;
  midVehicle: RoadClassId;
  lastVehicle: RoadClassId;
  airService: "unknown" | "freighter" | "belly";
  seaBasis: "lane" | "vessel";
  tradeLane: string;
  /** Set once the user picks a lane; until then it follows the route. */
  tradeLaneEdited?: boolean;
  containerType: "dry" | "reefer";
  tonnesPerTeu: number;
  vesselId: string;
  iwwVesselId: string;
  useCustom: boolean;
  customWtt?: number;
  customTtw?: number;
  customLabel: string;
  ref: string;
  date: string;
  businessUnit: string;
  commodity: string;
  direction: Direction;
  paidBy: PaidBy;
  notes: string;
}

const initialForm = (businessUnit: string): Form => ({
  method: "distance", mode: "road", distanceSource: "route", distanceBasis: "shortest", weightUnit: "ton", vehicleClass: "gvw-30-50", vehicleAuto: true, roadFuel: "diesel", refrigerated: false,
  fuelId: "diesel", fuelUnit: "l", firstMileKm: 25, lastMileKm: 25, firstSource: "route", lastSource: "route", firstVehicle: "gvw-3.5", midVehicle: "gvw-20-30", lastVehicle: "gvw-3.5", airService: "unknown", seaBasis: "vessel", tradeLane: "intra-me-india",
  containerType: "dry", tonnesPerTeu: 10, vesselId: DEFAULT_VESSEL_ID, iwwVesselId: "mv-85-110", useCustom: false, customLabel: "Carrier-reported emission factor",
  ref: "", date: todayIso(), businessUnit, commodity: "General cargo", direction: "outbound", paidBy: "company", notes: "",
});

const NOT_SPECIFIED: Place = { label: "Not specified", kind: "custom" };

function Step({ n, title, subtitle, children, dataTour, aside }: { n: number; title: string; subtitle?: string; children: ReactNode; dataTour?: string; aside?: ReactNode }) {
  return (
    <section className="card card-pad animate-rise" data-tour={dataTour}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-maroon-600 text-xs font-bold text-white">{n}</span>
          <div><h2 className="text-[15px] font-bold leading-snug">{title}</h2>{subtitle && <p className="mt-0.5 text-[13px] text-grey-600">{subtitle}</p>}</div>
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Large radio card used for the two top-level choices. */
function Choice({ active, onClick, icon, title, body, badge, disabled }: { active: boolean; onClick: () => void; icon: ReactNode; title: string; body: string; badge?: string; disabled?: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={active} disabled={disabled} onClick={onClick}
      className={cx("flex h-full items-start gap-3 rounded-xl border p-4 text-left transition disabled:cursor-not-allowed disabled:opacity-50", active ? "border-maroon-600 bg-maroon-50 shadow-[inset_0_0_0_1px_var(--color-maroon-600)]" : "border-stone-200 bg-white hover:border-maroon-300")}>
      <span className={cx("grid h-9 w-9 shrink-0 place-items-center rounded-lg", active ? "bg-maroon-600 text-white" : "bg-stone-100 text-grey-600")}>{icon}</span>
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2 text-[14px] font-bold">{title}{badge && <span className={cx("badge", active ? "badge-maroon" : "badge-stone")}>{badge}</span>}</span>
        <span className="mt-1 block text-[13px] leading-relaxed text-grey-600">{body}</span>
      </span>
    </button>
  );
}

/** Distance for the route: the Indian Railways network for rail (loaded on demand), estimates for other modes. */
function useRouteDistance(mode: CalcMode, origin?: Place, destination?: Place) {
  const network = mode === "courier" ? "road" : mode;
  const [state, setState] = useState<{ estimate?: DistanceEstimate; loading: boolean }>({ loading: false });
  useEffect(() => {
    const quick = estimateDistance(network, origin, destination);
    if ((network !== "rail" && network !== "sea") || !quick) { setState({ estimate: quick, loading: false }); return; }
    let cancelled = false;
    setState({ loading: true });
    measureDistance(network, origin, destination).then((estimate) => { if (!cancelled) setState({ estimate, loading: false }); }).catch(() => { if (!cancelled) setState({ estimate: quick, loading: false }); });
    return () => { cancelled = true; };
  }, [network, origin, destination]);
  return state;
}

/** Courier and part-truckload: pickup → origin hub → destination hub → delivery, each leg calculated from its places or entered. */
interface CourierRoute { first?: number; mid?: number; last?: number; firstAuto?: number; midAuto?: number; lastAuto?: number; firstCalc: boolean; midCalc: boolean; lastCalc: boolean }
function courierRoute(form: Form, routeKm: number | undefined): CourierRoute {
  const road = (a?: Place, b?: Place) => { const estimate = estimateDistance("road", a, b); return estimate ? Math.max(1, Math.round(estimate.km)) : undefined; };
  const firstAuto = form.originHub ? road(form.origin, form.originHub) : undefined;
  const lastAuto = form.destinationHub ? road(form.destinationHub, form.destination) : undefined;
  const midAuto = form.originHub || form.destinationHub ? road(form.originHub ?? form.origin, form.destinationHub ?? form.destination) : routeKm;
  const firstCalc = form.firstSource === "route" && firstAuto !== undefined, lastCalc = form.lastSource === "route" && lastAuto !== undefined;
  const midCalc = form.distanceSource === "route" && midAuto !== undefined;
  return { first: firstCalc ? firstAuto : form.firstMileKm, mid: midCalc ? midAuto : form.manualKm, last: lastCalc ? lastAuto : form.lastMileKm, firstAuto, midAuto, lastAuto, firstCalc, midCalc, lastCalc };
}

function buildInput(form: Form, tonnes: number | undefined, distanceKm: number | undefined, estimate: DistanceEstimate | undefined, courier?: CourierRoute): { legs: LegInput[]; hubs: HubInput[]; legMeta: LegMeta[] } | { error: string } {
  if (!tonnes || tonnes <= 0) return { error: "Enter the cargo weight." };
  const routeMethod = form.distanceSource === "manual" || !estimate ? "user" : estimate.method;
  const meta: LegMeta = { from: form.origin, to: form.destination, distanceMethod: routeMethod };
  const mode = form.mode;
  const share = form.sharePercent ? form.sharePercent / 100 : undefined;

  if (form.method === "fuel") {
    if (mode === "courier") return { error: "Courier shipments use carrier defaults. Choose Road to enter fuel." };
    if (!form.fuelQuantity || form.fuelQuantity <= 0) return { error: form.fuelId === "electricity" ? "Enter the electricity used." : "Enter the fuel used." };
    const base: LegInput = { mode, tonnes, distanceKm: distanceKm ?? 0, ...(mode === "road" ? { vehicleClass: form.vehicleClass } : {}) };
    const leg: LegInput = form.fuelId === "electricity"
      ? { ...base, ...(mode === "road" ? { fuel: "electric" as RoadFuel } : {}), method: "energy", energyKwh: form.fuelQuantity, gridKgPerKwh: form.gridFactor, allocationShare: share }
      : { ...base, method: "fuel", fuelId: form.fuelId, fuelQuantity: form.fuelUnit === "t" ? form.fuelQuantity * 1000 : form.fuelQuantity, fuelUnit: form.fuelUnit === "l" ? "l" : "kg", allocationShare: share };
    return { legs: [leg], hubs: [], legMeta: [{ ...meta, distanceMethod: distanceKm ? routeMethod : "user" }] };
  }

  if (mode === "courier" && courier) {
    if (!courier.first) return { error: "Enter the first-mile distance, from pickup to the origin hub." };
    if (!courier.mid) return { error: form.distanceSource === "manual" ? "Enter the line-haul distance between the hubs." : "Choose the places, or enter the line-haul distance between the hubs." };
    if (!courier.last) return { error: "Enter the last-mile distance, from the destination hub to delivery." };
    const legs: LegInput[] = [
      { mode: "road", tonnes, distanceKm: courier.first, vehicleClass: form.firstVehicle, fuel: "diesel", refrigerated: form.refrigerated, courierLeg: "first" },
      { mode: "road", tonnes, distanceKm: courier.mid, vehicleClass: form.midVehicle, fuel: "diesel", refrigerated: form.refrigerated, courierLeg: "mid" },
      { mode: "road", tonnes, distanceKm: courier.last, vehicleClass: form.lastVehicle, fuel: "diesel", refrigerated: form.refrigerated, courierLeg: "last" },
    ];
    const hubs: HubInput[] = [{ type: "transshipment", tonnes, label: form.originHub?.label ?? "Origin hub" }, { type: "transshipment", tonnes, label: form.destinationHub?.label ?? "Destination hub" }];
    const midMethod = !courier.midCalc ? "user" : form.originHub || form.destinationHub ? "road-estimate" : routeMethod;
    return { legs, hubs, legMeta: [
      { from: form.origin, to: form.originHub, distanceMethod: courier.firstCalc ? "road-estimate" : "user" },
      { from: form.originHub, to: form.destinationHub, distanceMethod: midMethod },
      { from: form.destinationHub, to: form.destination, distanceMethod: courier.lastCalc ? "road-estimate" : "user" },
    ] };
  }
  if (!distanceKm) return { error: form.distanceSource === "manual" ? "Enter the distance." : "Choose the origin and destination, or enter the distance yourself." };
  const custom = form.useCustom && form.customTtw !== undefined ? { customFactor: { label: form.customLabel || "Carrier-reported emission factor", wtt: form.customWtt ?? 0, ttw: form.customTtw } } : {};
  let leg: LegInput;
  if (mode === "road") {
    leg = form.roadFuel === "electric"
      ? { mode: "road", tonnes, distanceKm, vehicleClass: form.vehicleClass, fuel: "electric", method: "energy", gridKgPerKwh: form.gridFactor }
      : { mode: "road", tonnes, distanceKm, vehicleClass: form.vehicleClass, fuel: form.roadFuel, refrigerated: form.refrigerated, ...custom };
  } else if (mode === "rail") leg = { mode: "rail", tonnes, distanceKm, ...custom };
  else if (mode === "air") leg = { mode: "air", tonnes, distanceKm, airService: form.airService, airScope: form.origin?.country && form.destination?.country && (form.origin.country !== "IN" || form.destination.country !== "IN") ? "international" : "domestic", ...custom };
  else if (mode === "sea") leg = { mode: "sea", tonnes, distanceKm, distanceBasis: form.distanceSource === "manual" ? form.distanceBasis : "shortest", seaBasis: "vessel", vesselId: form.vesselId, ...custom };
  else leg = { mode: "iww", tonnes, distanceKm, iwwVesselId: form.iwwVesselId, ...custom };
  return { legs: [leg], hubs: [], legMeta: [meta] };
}

/** The record's legs back into the form, for editing a saved shipment. */
function formFromRecord(record: ShipmentRecord, current: Form): Form {
  const leg = record.kind === "courier" ? record.input.legs[1]! : record.input.legs[0]!;
  const measured = leg.method === "fuel" || (leg.method === "energy" && leg.energyKwh !== undefined);
  const fuelId: FuelId = leg.method === "energy" ? "electricity" : leg.fuelId ?? "diesel";
  return {
    ...current, method: measured ? "fuel" : "distance", mode: record.kind === "courier" ? "courier" : (leg.mode as CalcMode), origin: record.origin.kind === "custom" && record.origin.label === NOT_SPECIFIED.label ? undefined : record.origin,
    destination: record.destination.kind === "custom" && record.destination.label === NOT_SPECIFIED.label ? undefined : record.destination,
    distanceSource: "manual", manualKm: leg.distanceKm || undefined, weight: leg.tonnes, weightUnit: "ton", vehicleClass: leg.vehicleClass ?? current.vehicleClass, vehicleAuto: false,
    roadFuel: leg.fuel ?? "diesel", refrigerated: !!leg.refrigerated, fuelId, fuelQuantity: leg.method === "energy" ? leg.energyKwh : leg.fuelQuantity, fuelUnit: leg.method === "energy" ? "kWh" : leg.fuelUnit === "l" ? "l" : "kg",
    sharePercent: leg.allocationShare ? leg.allocationShare * 100 : undefined, gridFactor: leg.gridKgPerKwh, airService: leg.airService ?? "unknown", seaBasis: "vessel", tradeLane: leg.tradeLane ?? current.tradeLane, tradeLaneEdited: true,
    // Shipments saved by trade lane open as a container ship: TEMT now measures sea legs by vessel type and size.
    containerType: leg.containerType ?? "dry", tonnesPerTeu: leg.tonnesPerTeu ?? 10, vesselId: leg.vesselId ?? (leg.seaBasis === "lane" ? "container-ship-1-000-1-999-teu" : current.vesselId), iwwVesselId: leg.iwwVesselId ?? current.iwwVesselId,
    useCustom: !!leg.customFactor, customWtt: leg.customFactor?.wtt, customTtw: leg.customFactor?.ttw,
    firstMileKm: record.kind === "courier" ? record.input.legs[0]!.distanceKm : current.firstMileKm, lastMileKm: record.kind === "courier" ? record.input.legs[2]!.distanceKm : current.lastMileKm,
    originHub: record.kind === "courier" ? record.legMeta[0]?.to : undefined, destinationHub: record.kind === "courier" ? record.legMeta[2]?.from : undefined, firstSource: "manual", lastSource: "manual",
    firstVehicle: record.kind === "courier" ? record.input.legs[0]!.vehicleClass ?? current.firstVehicle : current.firstVehicle, midVehicle: record.kind === "courier" ? record.input.legs[1]!.vehicleClass ?? current.midVehicle : current.midVehicle, lastVehicle: record.kind === "courier" ? record.input.legs[2]!.vehicleClass ?? current.lastVehicle : current.lastVehicle,
    ref: record.ref, date: record.date, businessUnit: record.businessUnit, commodity: record.commodity, direction: record.direction, paidBy: record.paidBy, notes: record.notes ?? "",
  };
}

/** The emission factor as the result card shows it: per tonne-km for distance-based, per unit of fuel or energy otherwise. */
function factorRows(leg: ShipmentResult["legs"][number], result: ShipmentResult, form: Form, fuelBased: boolean): [string, string][] {
  if (leg.method === "distance") return [["Emission factor", `${fmt(result.intensityG, 1)} g CO₂e/t-km`]];
  if (leg.method === "energy") {
    const grid = leg.factor.wtt, kwh = grid > 0 ? leg.wttKg / grid : 0;
    return fuelBased
      ? [["Emission factor", `${fmt(grid, 3)} kg CO₂e/kWh · tank-to-wheel 0`], ["Electricity for this cargo", `${fmt(kwh, 1)} kWh`]]
      : [["Emission factor", `${fmt(result.intensityG, 1)} g CO₂e/t-km · tank-to-wheel 0`], ["Electricity", `${fmt(kwh, 1)} kWh × ${fmt(grid, 3)} kg/kWh`]];
  }
  const fuel = FUELS[form.fuelId];
  const perLitre = form.fuelUnit === "l" && fuel.density;
  return [
    ["Emission factor", perLitre ? `${fmt((leg.factor.wtt + leg.factor.ttw) * fuel.density!, 2)} kg CO₂e/litre` : `${fmt(leg.factor.wtt + leg.factor.ttw, 2)} ${leg.factor.unit}`],
    ["Share for this cargo", `${fmt(form.sharePercent ?? 100, 1)}% of the fuel`],
  ];
}

/** GLEC v3.3 Table 13a, step by step: energy at the vehicle, the allowances, the grid factor, and zero tank-to-wheel. */
function EvBreakdown({ vehicleClass, grid }: { vehicleClass: RoadClassId; grid?: number }) {
  const truck = INDIA_ELECTRIC_TRUCKS[vehicleClass]!;
  const drawn = EV_ENERGY_PROXY_KWH_PER_TKM[vehicleClass]!;
  const factor = grid ?? INDIA_GRID_KG_PER_KWH;
  const rows: [string, string][] = [
    ["Energy at the vehicle", `${truck.kwhPerTkm} kWh per tonne-km`],
    ["+ charging loss and out-of-route distance", `× ${1 + EV_CHARGING_LOSS} × ${1 + EV_DISTANCE_UPLIFT} = ${fmt(drawn, 4)} kWh drawn from the grid`],
    ["× electricity factor (well-to-tank)", `${fmt(factor, 3)} kg CO₂e per kWh${grid === undefined ? ` (CEA ${CEA_GRID_KG_PER_KWH} at generation, with grid losses and fuel production)` : ", your supplier's"}`],
    ["= Well-to-tank", `${fmt(drawn * factor * 1000, 1)} g CO₂e per tonne-km`],
    ["Tank-to-wheel", "0 g: an electric truck burns no fuel on board"],
  ];
  return (
    <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-[13px]">
      <p className="font-semibold text-ink">Electric truck: GLEC v3.3 Table 13a, {truck.row}{truck.nearest ? " (the nearest published row for this class)" : ""}</p>
      <dl className="mt-2 grid gap-1">
        {rows.map(([label, value]) => <div key={label} className="grid gap-x-3 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)]"><dt className="text-grey-600">{label}</dt><dd className="num font-semibold text-grey-800">{value}</dd></div>)}
      </dl>
      <p className="mt-2 text-[12px] leading-relaxed text-grey-500">Only electricity factors are used for electric trucks; no diesel value enters the calculation. For primary data, use the fuel-based method with kWh from charging records.</p>
    </div>
  );
}

const FUEL_SOURCE_NOTE: Partial<Record<CalcMode, string>> = {
  rail: "For rail, Indian Railways' diesel and electric locomotives use the same fuel and grid factors as other Indian transport.",
  air: "Jet fuel uses GLEC's single worldwide air fuel factor, aligned with IATA's recommended practice.",
};

/** The fuel's emission factor in full: tank-to-wheel, well-to-tank and the total, per kg and per litre, with its source. */
function FuelFactorCard({ fuelId, mode, unit, grid, share }: { fuelId: FuelId; mode: CalcMode; unit: FuelUnit; grid?: number; share?: number }) {
  const fuel = FUELS[fuelId];
  const electricity = fuelId === "electricity";
  const wtw = electricity ? grid ?? fuel.wtw : fuel.wtw;
  const per = (value: number) => (fuel.density && unit === "l" ? value * fuel.density : value);
  const unitLabel = electricity ? "kWh" : fuel.density && unit === "l" ? "litre" : "kg";
  const cells: [string, string][] = [["Tank-to-wheel", fmt(per(electricity ? 0 : fuel.ttw), 3)], ["Well-to-tank", fmt(per(electricity ? wtw : fuel.wtw - fuel.ttw), 3)], ["Well-to-wheel", fmt(per(wtw), 3)]];
  const source = electricity
    ? grid !== undefined ? "Your supplier's factor." : `Central Electricity Authority, CO₂ Baseline Database V22.0: ${CEA_GRID_KG_PER_KWH} kg CO₂ per kWh at generation for FY 2025–26, with transmission and distribution losses and upstream fuel production as in GLEC Framework v3.3 (pp. 81 and 108).`
    : `${SOURCES[fuel.source].title}, ${fuel.ref}${fuel.density ? `; ${fuel.density} kg per litre` : ""}.`;
  return (
    <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-[13px] leading-relaxed text-grey-700">
      <p className="font-semibold text-ink">Emission factor: {fuel.label}, kg CO₂e per {unitLabel}</p>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {cells.map(([label, value]) => <div key={label} className="rounded-lg bg-white px-2.5 py-2 ring-1 ring-stone-200"><p className="text-[11.5px] text-grey-500">{label}</p><p className="num font-bold text-ink">{value}</p></div>)}
      </div>
      <p className="mt-2"><span className="font-semibold text-grey-800">Source:</span> {source} {FUEL_SOURCE_NOTE[mode] ?? ""}</p>
      <p className="mt-1"><span className="font-semibold text-grey-800">Share for this cargo:</span> {fmt(share ?? 100, 1)}% of the {electricity ? "electricity" : "fuel"}{share ? "" : " (the vehicle carried only this cargo)"}.</p>
    </div>
  );
}

/** One leg of the courier route: its vehicle and its distance, calculated from the two places or entered. */
function CourierLeg({ title, vehicle, onVehicle, auto, source, onSource, manual, onManual, missing }: { title: string; vehicle: RoadClassId; onVehicle: (id: RoadClassId) => void; auto?: number; source: DistanceSource; onSource: (source: DistanceSource) => void; manual?: number; onManual: (km?: number) => void; missing: string }) {
  const calculated = source === "route" && auto !== undefined;
  return (
    <li className="ml-[15px] grid gap-3 border-l-2 border-dashed border-stone-300 py-3 pl-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] font-bold text-grey-800">{title}</p>
        {auto !== undefined && <Segmented size="sm" ariaLabel={`${title} distance source`} value={source} onChange={onSource} options={[{ value: "route", label: "Calculate", icon: <MapPinned size={12} aria-hidden="true" /> }, { value: "manual", label: "Enter", icon: <PencilLine size={12} aria-hidden="true" /> }]} />}
      </div>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <Field label="Vehicle"><Select ariaLabel={`${title} vehicle`} value={vehicle} onChange={onVehicle} options={ROAD_CLASSES.map((item) => ({ value: item.id, label: `${item.label} (${item.gvw})` }))} /></Field>
        {calculated
          ? <Field label="Distance"><p className="flex min-h-[42px] items-center gap-2 text-[14px]"><span className="num font-bold">{fmt(auto, 0)} km</span><span className="text-[12.5px] text-grey-500">road distance, calculated</span></p></Field>
          : <Field label="Distance" hint={auto === undefined ? missing : undefined}><NumberInput ariaLabel={`${title} distance in km`} value={manual} suffix="km" onChange={onManual} placeholder="e.g. 25" /></Field>}
      </div>
    </li>
  );
}

function CourierStop({ label, hint, value, onChange, placeholder, id }: { label: string; hint?: string; value?: Place; onChange: (place?: Place) => void; placeholder: string; id: string }) {
  return (
    <li className="grid grid-cols-[32px_minmax(0,1fr)] items-start gap-2">
      <span className="mt-[30px] grid h-8 w-8 place-items-center rounded-full bg-maroon-50 text-maroon-700 ring-1 ring-maroon-200"><MapPinned size={15} aria-hidden="true" /></span>
      <Field label={label} htmlFor={id} hint={hint}><PlaceInput id={id} value={value} onChange={onChange} kinds={MODE_PLACE_KINDS.courier} placeholder={placeholder} /></Field>
    </li>
  );
}

function CourierLadder({ form, set, courier, routeLoading }: { form: Form; set: (patch: Partial<Form>) => void; courier: CourierRoute; routeLoading: boolean }) {
  return (
    <ol className="grid">
      <CourierStop id="origin" label="Pickup (origin)" value={form.origin} onChange={(origin) => set({ origin })} placeholder="Locality, city or 6-digit PIN code" />
      <CourierLeg title="First mile: pickup to origin hub" vehicle={form.firstVehicle} onVehicle={(firstVehicle) => set({ firstVehicle })} auto={courier.firstAuto} source={form.firstSource} onSource={(firstSource) => set({ firstSource })}
        manual={form.firstMileKm} onManual={(firstMileKm) => set({ firstMileKm })} missing="Choose the origin hub to calculate it, or enter it from the carrier's records." />
      <CourierStop id="origin-hub" label="Origin hub" hint="Optional. The carrier's hub, depot or branch; if it is not on the map, enter the distances instead." value={form.originHub} onChange={(originHub) => set({ originHub })} placeholder="Hub locality, city or PIN code" />
      <CourierLeg title="Line haul: hub to hub" vehicle={form.midVehicle} onVehicle={(midVehicle) => set({ midVehicle })} auto={routeLoading ? undefined : courier.midAuto} source={form.distanceSource} onSource={(distanceSource) => set({ distanceSource, manualKm: form.manualKm ?? courier.midAuto })}
        manual={form.manualKm} onManual={(manualKm) => set({ manualKm })} missing="Choose the places to calculate it, or enter it." />
      <CourierStop id="destination-hub" label="Destination hub" hint="Optional, as for the origin hub." value={form.destinationHub} onChange={(destinationHub) => set({ destinationHub })} placeholder="Hub locality, city or PIN code" />
      <CourierLeg title="Last mile: destination hub to delivery" vehicle={form.lastVehicle} onVehicle={(lastVehicle) => set({ lastVehicle })} auto={courier.lastAuto} source={form.lastSource} onSource={(lastSource) => set({ lastSource })}
        manual={form.lastMileKm} onManual={(lastMileKm) => set({ lastMileKm })} missing="Choose the destination hub to calculate it, or enter it." />
      <CourierStop id="destination" label="Delivery (destination)" value={form.destination} onChange={(destination) => set({ destination })} placeholder="Locality, city or 6-digit PIN code" />
    </ol>
  );
}

/** What the map shows: the stops with coordinates and each leg, along the measured route where TEMT has one. */
function routeMapData(form: Form, estimate?: DistanceEstimate): { stops: MapStop[]; legs: MapLeg[] } | undefined {
  const point = (place: Place | undefined, role: MapStop["role"]): MapStop | undefined => (place && hasCoords(place) ? { lat: place.lat, lon: place.lon, label: place.label, role } : undefined);
  if (form.mode === "courier") {
    const stops = [point(form.origin, "origin"), point(form.originHub, "stop"), point(form.destinationHub, "stop"), point(form.destination, "destination")].filter((stop): stop is MapStop => !!stop);
    if (stops.length < 2) return undefined;
    return { stops, legs: stops.slice(1).map((stop, i) => ({ mode: "road" as const, from: stops[i]! as LatLon, to: stop as LatLon })) };
  }
  const a = point(form.origin, "origin"), b = point(form.destination, "destination");
  if (!a || !b) return undefined;
  return { stops: [a, b], legs: [{ mode: form.mode, from: a, to: b, path: form.distanceSource === "route" ? estimate?.path : undefined }] };
}

export function CalculateView() {
  const settings = useSettings();
  const shipments = useStore((state) => state.shipments);
  const toast = useToast();
  const router = useRouter();
  const [form, setForm] = useState<Form>(() => initialForm(settings.businessUnits[0] ?? "Operations"));
  const [editing, setEditing] = useState<ShipmentRecord | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [missing, setMissing] = useState({ ref: false, date: false });
  // Wide screens: the result's details scroll inside the panel, so point to the working when it is out of view.
  const details = useRef<HTMLDivElement>(null);
  const basis = useRef<HTMLDivElement>(null);
  const [scrollHint, setScrollHint] = useState({ moreBelow: false, basisBelow: false });
  const checkMore = () => {
    const box = details.current, start = basis.current;
    const next = box && start ? { moreBelow: box.scrollHeight - box.scrollTop - box.clientHeight > 8, basisBelow: start.offsetTop + 40 > box.scrollTop + box.clientHeight } : { moreBelow: false, basisBelow: false };
    setScrollHint((current) => (current.moreBelow === next.moreBelow && current.basisBelow === next.basisBelow ? current : next));
  };
  useEffect(checkMore);
  useEffect(() => { window.addEventListener("resize", checkMore); return () => window.removeEventListener("resize", checkMore); }, []);
  const { moreBelow, basisBelow } = scrollHint;
  const [duplicate, setDuplicate] = useState<{ existing: ShipmentRecord; record: ShipmentRecord; again: boolean } | null>(null);
  const set = (patch: Partial<Form>) => setForm((current) => ({ ...current, ...patch }));
  const tonnes = form.weight === undefined ? undefined : form.weightUnit === "kg" ? form.weight / 1000 : form.weight;

  // Deep links: ?mode=, ?method=, ?t= from the Copilot and Compare, and ?edit=<id> from the ledger.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get("mode") as CalcMode | null;
    if (mode && MODES.some((item) => item.id === mode)) set({ mode });
    if (params.get("method") === "fuel") set({ method: "fuel" });
    const t = Number(params.get("t"));
    if (t > 0) set({ weight: t, weightUnit: "ton" });
    const edit = params.get("edit");
    if (edit) {
      const record = getState().shipments.find((item) => item.id === edit);
      if (record && (record.kind === "single" || record.kind === "courier")) {
        setEditing(record);
        setShowMore(true);
        setForm((current) => formFromRecord(record, current));
      } else if (record) router.replace(`/app/chain/?edit=${record.id}`);
    }
  }, [router]);

  const route = useRouteDistance(form.mode, form.origin, form.destination);
  // Compare modes and the transport chain open with these places, exactly as chosen here.
  useEffect(() => { if (form.origin && form.destination) saveHandoff({ from: form.origin, to: form.destination, tonnes, mode: form.mode }); }, [form.origin, form.destination, tonnes, form.mode]);
  const calculatedKm = route.estimate ? Math.max(1, Math.round(route.estimate.km)) : undefined;
  const distanceKm = form.distanceSource === "manual" ? form.manualKm : calculatedKm;

  // Suggest a truck class that fits the cargo until the user picks one.
  // Before paint, so the result never flashes an intermediate truck class while the weight is typed.
  useLayoutEffect(() => { if (form.vehicleAuto && tonnes) set({ vehicleClass: vehicleForTonnes(tonnes) }); }, [tonnes, form.vehicleAuto]);
  const courier = useMemo(() => (form.mode === "courier" ? courierRoute(form, calculatedKm) : undefined), [form, calculatedKm]);
  const built = useMemo(() => buildInput(form, tonnes, form.method === "fuel" ? (form.distanceSource === "manual" ? form.manualKm : calculatedKm) : distanceKm, route.estimate, courier), [form, tonnes, distanceKm, calculatedKm, route.estimate, courier]);
  const calc = useMemo<{ result?: ShipmentResult; error?: string }>(() => {
    if ("error" in built) return { error: built.error };
    try { return { result: calculateShipment({ legs: built.legs, hubs: built.hubs }, settings.factorSet) }; } catch (error) { return { error: error instanceof Error ? error.message : "Calculation failed." }; }
  }, [built, settings.factorSet]);

  const fuelOptions = form.mode === "courier" ? [] : FUEL_OPTIONS[form.mode];
  const fuelOption = fuelOptions.find((option) => option.id === form.fuelId) ?? fuelOptions[0];
  const roadFuels = (["diesel", "cng", "petrol"] as const).filter((fuel) => ROAD_FACTORS[settings.factorSet][form.vehicleClass]?.[fuel] || ROAD_FACTORS.temt[form.vehicleClass]?.[fuel]);
  const result = calc.result;
  const headline = result ? emissions(result.wtwKg) : null;
  const mainLeg = result?.legs[form.mode === "courier" ? 1 : 0];
  const vehicle = ROAD_CLASSES.find((item) => item.id === form.vehicleClass)!;
  const reference = REFERENCE[form.mode];
  const place = PLACE[form.mode];
  const fuelBased = form.method === "fuel";

  const chooseMethod = (method: Method) => set({ method, mode: method === "fuel" && form.mode === "courier" ? "road" : form.mode });
  // Keep the fuel and its unit valid for the mode (for example after switching method or arriving from a link).
  useEffect(() => {
    if (!fuelBased || !fuelOption) return;
    if (form.fuelId !== fuelOption.id || !fuelOption.units.includes(form.fuelUnit)) set({ fuelId: fuelOption.id, fuelUnit: fuelOption.units.includes(form.fuelUnit) ? form.fuelUnit : fuelOption.units[0]! });
  }, [fuelBased, fuelOption, form.fuelId, form.fuelUnit]); // eslint-disable-line react-hooks/exhaustive-deps
  const chooseMode = (mode: CalcMode) => {
    // Places carry over only between modes that use the same kind of place (road and courier).
    const placesChange = PLACE[mode].kinds.join() !== PLACE[form.mode].kinds.join();
    const options = mode === "courier" ? [] : FUEL_OPTIONS[mode];
    const fuel = options.find((option) => option.id === form.fuelId) ?? options[0];
    set({ mode, origin: placesChange ? undefined : form.origin, destination: placesChange ? undefined : form.destination, fuelId: fuel?.id ?? form.fuelId, fuelUnit: fuel && !fuel.units.includes(form.fuelUnit) ? fuel.units[0]! : form.fuelUnit });
  };
  const chooseFuel = (fuelId: FuelId) => { const option = fuelOptions.find((item) => item.id === fuelId)!; set({ fuelId, fuelUnit: option.units.includes(form.fuelUnit) ? form.fuelUnit : option.units[0]! }); };
  const useManual = () => set({ distanceSource: "manual", manualKm: form.manualKm ?? calculatedKm });

  const commit = (record: ShipmentRecord, again: boolean, replace?: ShipmentRecord) => saveOrAsk(() => {
    if (replace) {
      actions.updateShipment(replace.id, { ...record, id: replace.id, createdAt: replace.createdAt, source: replace.source });
      toast({ tone: "ok", message: `Updated ${record.ref}: ${emissionsText(result!.wtwKg)}.`, action: { label: "View", onClick: () => router.push("/app/shipments/") } });
    } else {
      actions.addShipments([record]);
      toast({ tone: "ok", message: `Saved ${record.ref}: ${emissionsText(result!.wtwKg)}.`, action: { label: "View", onClick: () => router.push("/app/shipments/") } });
    }
    if (editing) { router.push("/app/shipments/"); return; }
    if (again) set({ origin: undefined, destination: undefined, manualKm: undefined, weight: undefined, ref: "", fuelQuantity: undefined });
  }, `shipment ${record.ref}`);

  const save = (again: boolean) => {
    if (!result || "error" in built) return;
    if (!fuelBased && (!form.origin || !form.destination)) { toast({ tone: "warn", message: "Add an origin and destination to save this shipment." }); return; }
    // The transport document number and dispatch date are what make a saved shipment traceable.
    const gaps = { ref: !form.ref.trim(), date: !form.date };
    if (gaps.ref || gaps.date) {
      setMissing(gaps);
      // After the error message renders, so the layout shift cannot leave the field off screen.
      requestAnimationFrame(() => {
        const field = document.getElementById(gaps.ref ? "reference" : "dispatch-date");
        field?.scrollIntoView({ block: "center" });
        field?.focus({ preventScroll: true });
      });
      return;
    }
    const record = buildRecord({ ref: form.ref.trim(), date: form.date, businessUnit: form.businessUnit, commodity: form.commodity, origin: form.origin ?? NOT_SPECIFIED, destination: form.destination ?? NOT_SPECIFIED, direction: form.direction, paidBy: form.paidBy, kind: form.mode === "courier" ? "courier" : "single", legs: built.legs, legMeta: built.legMeta, hubs: built.hubs, source: "manual", notes: form.notes || undefined });
    if (editing) { commit({ ...record, ref: form.ref.trim() || editing.ref }, again, editing); return; }
    const existing = form.ref.trim() ? shipments.find((item) => item.ref.trim().toLowerCase() === form.ref.trim().toLowerCase()) : undefined;
    if (existing) { setDuplicate({ existing, record, again }); return; }
    commit(record, again);
  };

  const compareHref = form.origin && form.destination && hasCoords(form.origin) && hasCoords(form.destination) ? `/app/compare/?from=${encodeURIComponent(form.origin.label)}&to=${encodeURIComponent(form.destination.label)}${tonnes ? `&t=${tonnes}` : ""}` : undefined;
  const mapData = useMemo(() => routeMapData(form, route.estimate), [form, route.estimate]);

  let n = 0;
  return (
    <div>
      {!editing && <CalcTabs onNavigate={() => form.origin && form.destination && saveHandoff({ from: form.origin, to: form.destination, tonnes })} />}
      <PageHeader eyebrow={editing ? `Editing ${editing.ref}` : "Calculate"} title={editing ? "Edit shipment" : "Calculate a shipment"} description="Choose how you want to calculate, then enter only what that method needs. The result updates as you type, with every step shown." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="grid content-start gap-5">
          <Step n={++n} title="How do you want to calculate?" subtitle="ISO 14083 prefers measured fuel or energy where you have it." dataTour="method-picker">
            <div className="grid gap-3 md:grid-cols-2" role="radiogroup" aria-label="Calculation method">
              <Choice active={!fuelBased} onClick={() => chooseMethod("distance")} icon={<Route size={18} aria-hidden="true" />} title="Distance-based" badge="Default factors"
                body="Cargo weight × distance × emission factor. Use when you know the route and the weight." />
              <Choice active={fuelBased} onClick={() => chooseMethod("fuel")} icon={<Fuel size={18} aria-hidden="true" />} title="Fuel-based" badge="Primary data"
                body="Fuel or electricity actually used × its emission factor. Most accurate; the route is optional." />
            </div>
          </Step>

          <Step n={++n} title="Transport mode" dataTour="mode-picker">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-6" role="radiogroup" aria-label="Transport mode">
              {MODES.map((mode) => {
                const Icon = mode.icon;
                const active = form.mode === mode.id;
                const disabled = fuelBased && mode.id === "courier";
                return (
                  <button key={mode.id} type="button" role="radio" aria-checked={active} disabled={disabled} title={disabled ? "Courier shipments use carrier defaults; choose Road to enter fuel" : mode.hint} onClick={() => chooseMode(mode.id)}
                    className={cx("group flex flex-col items-center gap-2 rounded-xl border px-2 py-3.5 text-center text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40", active ? "border-maroon-600 bg-maroon-50 text-maroon-800 shadow-[inset_0_0_0_1px_var(--color-maroon-600)]" : "border-stone-200 bg-white text-grey-700 hover:border-maroon-300")}>
                    <Icon size={22} aria-hidden="true" className={active ? "text-maroon-600" : "text-grey-500 group-hover:text-maroon-600"} />{mode.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-3 text-[13px] text-grey-600">{MODES.find((mode) => mode.id === form.mode)!.hint}.{fuelBased && " Courier is not available for fuel-based calculation because carriers pool many consignments."}</p>
          </Step>

          {fuelBased ? (
            <Step n={++n} title={form.fuelId === "electricity" ? "Electricity used" : "Fuel used"} subtitle="From fuel bills, a fuel card, telematics or charging records.">
              <div className="grid items-start gap-4 md:grid-cols-2">
                <div className="md:col-span-2"><Field label="Fuel or energy">
                  <Segmented ariaLabel="Fuel or energy" value={fuelOption!.id} onChange={chooseFuel} options={fuelOptions.map((option) => ({ value: option.id, label: option.label, icon: option.id === "electricity" ? <Zap size={13} aria-hidden="true" /> : <Fuel size={13} aria-hidden="true" /> }))} />
                </Field></div>
                <Field label="Quantity" htmlFor="fuel-quantity">
                  <div className="flex gap-2">
                    <div className="min-w-0 flex-1"><NumberInput id="fuel-quantity" value={form.fuelQuantity} suffix={fuelOption!.units.length > 1 ? undefined : form.fuelUnit} onChange={(fuelQuantity) => set({ fuelQuantity })} placeholder={form.fuelUnit === "kWh" ? "e.g. 420" : form.fuelUnit === "t" ? "e.g. 18.5" : "e.g. 315"} /></div>
                    {fuelOption!.units.length > 1 && <Segmented ariaLabel="Fuel unit" value={form.fuelUnit} onChange={(fuelUnit) => set({ fuelUnit })} options={fuelOption!.units.map((unit) => ({ value: unit, label: UNIT_LABEL[unit] }))} />}
                  </div>
                </Field>
                <Field label="Share of this fuel for the cargo" htmlFor="share" hint="For a shared vehicle, e.g. 40%. Leave blank if the vehicle carried only this cargo.">
                  <NumberInput id="share" value={form.sharePercent} suffix="%" onChange={(sharePercent) => set({ sharePercent })} placeholder="100" />
                </Field>
                {form.fuelId === "electricity" && (
                  <Field label="Electricity emission factor" htmlFor="grid" hint={`Blank uses Indian grid electricity at the point of use, ${INDIA_GRID_KG_PER_KWH} kg CO₂e per kWh (CEA V22.0, FY 2025–26, as in GLEC v3.3). Enter your supplier's factor for renewable power.`}>
                    <NumberInput id="grid" value={form.gridFactor} suffix="kg/kWh" onChange={(gridFactor) => set({ gridFactor })} placeholder={String(INDIA_GRID_KG_PER_KWH)} />
                  </Field>
                )}
                <div className="md:col-span-2"><FuelFactorCard fuelId={form.fuelId} mode={form.mode} unit={form.fuelUnit} grid={form.gridFactor} share={form.sharePercent} /></div>
              </div>
            </Step>
          ) : null}

          {form.mode === "courier" ? (
            <Step n={++n} title="Route through the carrier's hubs" subtitle="Pickup → origin hub → destination hub → delivery. Each leg has its own vehicle; its distance is calculated from the places, or entered when a hub is not on the map." dataTour="route">
              <CourierLadder form={form} set={set} courier={courier!} routeLoading={route.loading} />
              {mapData && <div className="mt-5"><RouteMap stops={mapData.stops} legs={mapData.legs} height={280} /></div>}
            </Step>
          ) : (
            <Step n={++n} title="Route and distance" subtitle={fuelBased ? "Where the fuel was used: for reporting by lane, the map and emissions per tonne-km. The emissions come from the fuel." : "Calculate the distance from the route, or enter the distance from your own records."} dataTour="route">
              <div className="grid items-start gap-3 md:grid-cols-[1fr_auto_1fr]">
                <Field label={form.mode === "rail" ? "From station" : form.mode === "air" ? "From airport" : form.mode === "sea" ? "From port" : form.mode === "iww" ? "From terminal" : "From"} htmlFor="origin"><PlaceInput id="origin" value={form.origin} onChange={(origin) => set({ origin })} kinds={place.kinds} placeholder={place.placeholder} /></Field>
                <button type="button" className="btn btn-ghost btn-icon justify-self-center md:mt-[26px]" onClick={() => set({ origin: form.destination, destination: form.origin })} aria-label="Swap origin and destination"><ArrowRightLeft size={17} /></button>
                <Field label={form.mode === "rail" ? "To station" : form.mode === "air" ? "To airport" : form.mode === "sea" ? "To port" : form.mode === "iww" ? "To terminal" : "To"} htmlFor="destination"><PlaceInput id="destination" value={form.destination} onChange={(destination) => set({ destination })} kinds={place.kinds} placeholder={place.placeholder} /></Field>
              </div>

              <div className="mt-5 grid gap-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="label">Distance</p>
                  <Segmented ariaLabel="Distance source" value={form.distanceSource} onChange={(source) => (source === "manual" ? useManual() : set({ distanceSource: "route" }))}
                    options={[{ value: "route", label: "Calculate from route", icon: <MapPinned size={13} aria-hidden="true" /> }, { value: "manual", label: "Enter manually", icon: <PencilLine size={13} aria-hidden="true" /> }]} />
                </div>
                {form.distanceSource === "route" ? (
                  <div className="flex items-start gap-3 rounded-xl border border-stone-200 bg-stone-50 p-4" aria-live="polite">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white text-maroon-700 ring-1 ring-stone-200">{route.loading ? <LoaderCircle size={17} className="animate-spin" aria-hidden="true" /> : <Calculator size={17} aria-hidden="true" />}</span>
                    {route.loading ? <p className="text-[14px] text-grey-600">{form.mode === "sea" ? "Finding the sea route…" : "Finding the rail route…"}</p>
                      : route.estimate ? (
                        <div className="min-w-0">
                          <p className="num text-[22px] font-bold leading-tight">{fmt(calculatedKm!, 0)} km</p>
                          <p className="mt-0.5 text-[13px] font-semibold text-grey-800">{DISTANCE_LABELS[route.estimate.method]}</p>
                          <p className="mt-1 text-[13px] leading-relaxed text-grey-600">{route.estimate.note}</p>
                          <button type="button" className="mt-1.5 text-[13px] font-semibold text-maroon-700 hover:underline" onClick={useManual}>Have the actual distance? Enter it instead</button>
                        </div>
                      ) : (
                        <p className="text-[14px] text-grey-600">{form.origin && form.destination ? <>One of these places is not on the map, so the distance cannot be calculated. <button type="button" className="font-semibold text-maroon-700 hover:underline" onClick={useManual}>Enter the distance</button>.</> : "Choose both places to calculate the distance."}</p>
                      )}
                  </div>
                ) : (
                  <div className="grid items-start gap-3 md:grid-cols-2">
                    <Field label="Distance travelled" htmlFor="distance" hint="From a trip sheet, GPS record, e-way bill or carrier invoice.">
                      <NumberInput id="distance" value={form.manualKm} suffix="km" onChange={(manualKm) => set({ manualKm })} placeholder="e.g. 1,420" />
                    </Field>
                    {form.mode === "sea" && (
                      <Field label="Distance basis" info="Non-container sea factors assume the shortest feasible route and include a distance adjustment. If you enter the distance the ship actually sailed, the adjustment is skipped.">
                        <Segmented ariaLabel="Distance basis" value={form.distanceBasis} onChange={(distanceBasis) => set({ distanceBasis })} options={[{ value: "shortest", label: "Shortest route" }, { value: "actual", label: "Actual sailed" }]} />
                      </Field>
                    )}
                  </div>
                )}
              </div>
              {mapData && <div className="mt-5"><RouteMap stops={mapData.stops} legs={mapData.legs} height={280} /></div>}
            </Step>
          )}

          <Step n={++n} title="Cargo">
            <div className="grid items-start gap-4 md:grid-cols-2">
              <Field label="Cargo weight" htmlFor="tonnes" hint="Weight of this shipment, not the vehicle's capacity.">
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1"><NumberInput id="tonnes" value={form.weight} onChange={(weight) => set({ weight })} placeholder={form.weightUnit === "ton" ? "e.g. 18" : "e.g. 750"} /></div>
                  <Segmented ariaLabel="Weight unit" value={form.weightUnit} onChange={(weightUnit) => set({ weightUnit, weight: form.weight === undefined || weightUnit === form.weightUnit ? form.weight : weightUnit === "kg" ? form.weight * 1000 : form.weight / 1000 })} options={[{ value: "ton", label: "TON" }, { value: "kg", label: "KG" }]} />
                </div>
              </Field>
              {(form.mode === "road" || form.mode === "courier") && !fuelBased && !(form.mode === "road" && form.roadFuel === "electric") && (
                <Field label="Temperature control">
                  <div className="flex min-h-[42px] items-center"><Toggle checked={form.refrigerated} onChange={(refrigerated) => set({ refrigerated, containerType: refrigerated ? "reefer" : "dry" })} label={<span className="inline-flex items-center gap-1.5"><Snowflake size={14} aria-hidden="true" /> Refrigerated</span>} description="Adds TEMT's refrigeration uplift" /></div>
                </Field>
              )}
            </div>
          </Step>

          {!fuelBased && (
            <Step n={++n} title={form.mode === "road" ? "Vehicle" : form.mode === "courier" ? "Hubs" : form.mode === "sea" ? "Vessel" : form.mode === "air" ? "Aircraft" : form.mode === "iww" ? "Inland vessel" : "Rail service"}>
              {form.mode === "road" && (
                <div className="grid gap-5">
                  <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3 2xl:grid-cols-4" role="radiogroup" aria-label="Truck class">
                    {ROAD_CLASSES.map((item) => (
                      <button key={item.id} type="button" role="radio" aria-checked={form.vehicleClass === item.id} onClick={() => set({ vehicleClass: item.id, vehicleAuto: false })}
                        className={cx("rounded-xl border p-3 text-left transition", form.vehicleClass === item.id ? "border-maroon-600 bg-maroon-50 shadow-[inset_0_0_0_1px_var(--color-maroon-600)]" : "border-stone-200 bg-white hover:border-maroon-300")}>
                        <p className="text-[13px] font-bold">{item.label}</p>
                        <p className="mt-0.5 text-xs text-grey-600">{item.gvw} GVW · payload {item.payload}</p>
                        <p className="mt-1 text-[11.5px] text-grey-500">{item.typical}</p>
                      </button>
                    ))}
                  </div>
                  {tonnes && tonnes > vehicle.payloadMaxT && <p className="callout callout-info"><Truck size={16} aria-hidden="true" /> {fmt(tonnes, 1)} ton is more than one {vehicle.label.toLowerCase()} carries. That's fine: emissions scale with tonne-km, so several trucks are covered.</p>}
                  <div className="grid items-start gap-4 md:grid-cols-2">
                    <Field label="Fuel">
                      <Segmented ariaLabel="Fuel" value={form.roadFuel} onChange={(roadFuel) => set({ roadFuel })}
                        options={[...roadFuels.map((fuel) => ({ value: fuel as RoadFuel, label: fuel === "cng" ? "CNG" : fuel[0]!.toUpperCase() + fuel.slice(1), icon: <Fuel size={13} aria-hidden="true" /> })), { value: "electric" as RoadFuel, label: "Electric", icon: <Zap size={13} aria-hidden="true" /> }]} />
                    </Field>
                    {form.roadFuel === "electric" && (
                      <Field label="Electricity emission factor" htmlFor="grid" hint={`Blank uses Indian grid electricity at the point of use, ${INDIA_GRID_KG_PER_KWH} kg CO₂e per kWh (CEA V22.0, as in GLEC v3.3).`}>
                        <NumberInput id="grid" value={form.gridFactor} suffix="kg/kWh" onChange={(gridFactor) => set({ gridFactor })} placeholder={String(INDIA_GRID_KG_PER_KWH)} />
                      </Field>
                    )}
                  </div>
                  {form.roadFuel === "electric" && INDIA_ELECTRIC_TRUCKS[form.vehicleClass] && <EvBreakdown vehicleClass={form.vehicleClass} grid={form.gridFactor} />}
                </div>
              )}
              {form.mode === "courier" && <p className="text-[14px] leading-relaxed text-grey-700">Each hub adds one transshipment: {HUB_TYPES.transshipment.ambient} kg CO₂e per tonne handled (GLEC v3.3 Table 3, Fraunhofer IML default for hubs, which covers Indian hubs). The vehicles for each leg are chosen in the route above; each leg uses TEMT's courier defaults for first mile, line haul and last mile.</p>}
              {form.mode === "rail" && <p className="text-[14px] leading-relaxed text-grey-700">Indian Railways average for mixed diesel and electric traction. The distance is measured station to station; to add road transport to and from the stations, use <Link href="/app/compare/" className="font-semibold text-maroon-700 underline">Compare modes</Link> or the <Link href="/app/chain/" className="font-semibold text-maroon-700 underline">chain builder</Link>.</p>}
              {form.mode === "air" && (!form.origin?.country || !form.destination?.country || (form.origin.country === "IN" && form.destination.country === "IN")
                ? <p className="text-[14px] leading-relaxed text-grey-700">Indian domestic air uses GLEC v3.3's Indian value for all aircraft: {fmt((INDIA_DOMESTIC_AIR.wtt + INDIA_DOMESTIC_AIR.ttw) * 1000, 0)} g CO₂e per tonne-km, from DGCA traffic and fuel data, on the great-circle distance plus GLEC's 95 km allowance for routing and holding.</p>
                : <p className="text-[14px] leading-relaxed text-grey-700">International air uses GLEC v3.3's Table 1 values for aircraft type unknown: {fmt((INTERNATIONAL_AIR.shortHaul.wtt + INTERNATIONAL_AIR.shortHaul.ttw) * 1000, 0)} g CO₂e per tonne-km for flights under 1,500 km and {fmt((INTERNATIONAL_AIR.longHaul.wtt + INTERNATIONAL_AIR.longHaul.ttw) * 1000, 0)} g for longer flights, on the great-circle distance plus GLEC's 95 km allowance for routing and holding.</p>)}
              {form.mode === "sea" && (
                <div className="grid gap-3">
                  <VesselPicker value={form.vesselId} onChange={(vesselId) => set({ vesselId, seaBasis: "vessel" })} />
                  <p className="text-[13px] leading-relaxed text-grey-600">TEMT's sea factors by vessel type and size, from the TCI–IIMB Supply Chain Sustainability Lab (GLEC v3.3 Tables 14–17 for the one type TEMT does not cover, Ro-Pax ferries). For container cargo choose Container ship and the ship's size in TEU.</p>
                </div>
              )}
              {form.mode === "iww" && <Field label="Inland vessel" hint="International defaults, based mainly on European operations. Use operator data for National Waterways where available."><Select value={form.iwwVesselId} onChange={(iwwVesselId) => set({ iwwVesselId })} options={IWW_VESSELS.map((vessel) => ({ value: vessel.id, label: vessel.label }))} /></Field>}
              {form.mode !== "courier" && form.roadFuel !== "electric" && (
                <div className="mt-5 border-t border-stone-200 pt-4">
                  <Toggle checked={form.useCustom} onChange={(useCustom) => set({ useCustom })} label="Use a carrier-specific emission factor" description="Primary data from your carrier or telematics, in kg CO₂e per tonne-km." />
                  {form.useCustom && (
                    <div className="mt-3 grid items-start gap-3 md:grid-cols-3">
                      <Field label="Name"><input className="input" value={form.customLabel} onChange={(event) => set({ customLabel: event.target.value })} /></Field>
                      <Field label="Tank-to-wheel" htmlFor="custom-ttw"><NumberInput id="custom-ttw" value={form.customTtw} suffix="kg/t-km" onChange={(customTtw) => set({ customTtw })} /></Field>
                      <Field label="Well-to-tank" htmlFor="custom-wtt"><NumberInput id="custom-wtt" value={form.customWtt} suffix="kg/t-km" onChange={(customWtt) => set({ customWtt })} /></Field>
                    </div>
                  )}
                </div>
              )}
            </Step>
          )}

          <Step n={++n} title="Shipment reference" subtitle="Needed to save, so every shipment can be traced to its transport document. Saving a reference that already exists offers to update that shipment.">
            <div className="grid items-start gap-4 md:grid-cols-2">
              <Field label={reference.label} htmlFor="reference" required error={missing.ref ? `Enter the ${reference.label} to save this shipment.` : undefined}>
                <input id="reference" className="input" required aria-invalid={missing.ref} value={form.ref} placeholder={reference.placeholder} onChange={(event) => { set({ ref: event.target.value }); setMissing((current) => ({ ...current, ref: false })); }} />
              </Field>
              <Field label="Dispatch date" htmlFor="dispatch-date" required error={missing.date ? "Enter the dispatch date to save this shipment." : undefined}>
                <input id="dispatch-date" type="date" className="input" required aria-invalid={missing.date} value={form.date} onChange={(event) => { set({ date: event.target.value }); setMissing((current) => ({ ...current, date: false })); }} />
              </Field>
            </div>
            <button type="button" className="mt-4 flex items-center gap-1.5 text-[13px] font-semibold text-maroon-700" onClick={() => setShowMore(!showMore)} aria-expanded={showMore}>
              <ChevronDown size={15} className={cx("transition", showMore && "rotate-180")} aria-hidden="true" /> More details (optional): business unit, commodity, direction, notes
            </button>
            {showMore && (
              <div className="mt-3 grid items-start gap-3 border-t border-stone-200 pt-4 md:grid-cols-2 animate-fade">
                <Field label="Business unit"><input className="input" list="bu-list" value={form.businessUnit} onChange={(event) => set({ businessUnit: event.target.value })} /><datalist id="bu-list">{[...new Set([...settings.businessUnits, ...shipments.map((row) => row.businessUnit)])].map((unit) => <option key={unit} value={unit} />)}</datalist></Field>
                <Field label="Commodity"><input className="input" value={form.commodity} onChange={(event) => set({ commodity: event.target.value })} /></Field>
                <Field label="Direction"><Select value={form.direction} onChange={(direction) => set({ direction })} options={(Object.keys(DIRECTION_LABELS) as Direction[]).map((key) => ({ value: key, label: DIRECTION_LABELS[key] }))} /></Field>
                <div className="md:col-span-2"><Field label="Notes"><input className="input" value={form.notes} onChange={(event) => set({ notes: event.target.value })} placeholder="Optional" /></Field></div>
              </div>
            )}
          </Step>
        </div>

        {/* On wide screens the result stays in view: the headline and Save stay put while the working scrolls between them. */}
        <aside className="lg:sticky lg:top-24 lg:flex lg:max-h-[calc(100vh-7.5rem)] lg:flex-col lg:self-start" data-tour="result">
          <div className="overflow-hidden rounded-[var(--radius-card)] border border-stone-200 bg-white shadow-[var(--shadow-card)] lg:flex lg:min-h-0 lg:flex-col">
            <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-maroon-800 via-maroon-800 to-maroon-950 px-6 py-6 text-white">
              <svg className="pointer-events-none absolute -right-8 -top-8 h-40 w-40 text-white/[0.06]" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="none" stroke="currentColor" strokeWidth="12" /></svg>
              <p className="text-[13px] font-semibold text-maroon-100">Well-to-wheel emissions</p>
              {headline ? <p className="mt-2 flex items-baseline gap-2"><span className="num text-[44px] font-bold leading-none tracking-tight">{headline.value}</span><span className="text-lg font-semibold text-maroon-100">{headline.unit}</span></p>
                : <p className="mt-3 text-[15px] text-maroon-100">{calc.error ?? "Enter the details to see the result."}</p>}
              {result && <p className="mt-2 text-[13px] text-maroon-100">{fuelBased ? `${fmt(form.fuelQuantity ?? 0, 2)} ${form.fuelUnit === "l" ? "litres" : form.fuelUnit === "t" ? "tonnes" : form.fuelUnit} of ${form.fuelId === "electricity" ? "electricity" : FUELS[form.fuelId].label}` : `${fmt(result.cargoTonnes, 2)} ton over ${fmt(result.distanceKm, 0)} km`} · {fuelBased ? "fuel-based" : "distance-based"}</p>}
            </div>
            {result && mainLeg && (
              <div className="relative lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
              <div ref={details} onScroll={checkMore} className="relative grid gap-5 p-6 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain">
                <StageBar ttw={result.ttwKg} wtt={result.wttKg} hub={result.hubKg} />
                <dl className="grid grid-cols-2 gap-3 text-[13px]">
                  {([
                    ...factorRows(mainLeg, result, form, fuelBased),
                    ["Intensity per ton", `${fmt(result.kgPerTonne, 1)} kg CO₂e/ton`],
                    ["Transport activity", result.tonneKm > 0 ? `${fmt(result.tonneKm, 0)} t-km` : "No route given"],
                    ["Distance", result.distanceKm > 0 ? `${fmt(result.distanceKm, 0)} km · ${form.mode === "courier" ? "3 legs" : form.distanceSource === "manual" ? "entered" : "calculated"}` : "–"],
                  ] as [string, string][]).map(([label, value]) => (
                    <div key={label} className="rounded-lg bg-stone-50 p-3"><dt className="text-xs text-grey-600">{label}</dt><dd className="num mt-0.5 font-bold">{value}</dd></div>
                  ))}
                </dl>
                <Strategies mode={form.mode} result={result} vehicleClass={form.vehicleClass} roadFuel={form.roadFuel} vesselId={form.vesselId} electric={form.mode === "road" && (form.roadFuel === "electric" || (fuelBased && form.fuelId === "electricity"))} compareHref={compareHref} />
                <div className="flex flex-wrap gap-2">
                  <span className={cx("badge", result.dataQuality === "primary" ? "badge-ok" : "badge-stone")}>{result.dataQuality === "primary" && <BadgeCheck size={12} aria-hidden="true" />}{result.dataQuality === "primary" ? "Primary data" : result.dataQuality === "modelled" ? "Modelled data" : "Default factors"}</span>
                  {result.legs.some((leg) => leg.uplifts.length) && <span className="badge badge-info">Adjusted</span>}
                </div>
                <p className="text-[12.5px] leading-relaxed text-grey-600"><span className="font-semibold text-grey-800">Factor source:</span> {factorSource(mainLeg)}.</p>
                {[...new Set(result.legs.flatMap((leg) => leg.warnings))].map((warning, i) => <p key={i} className="callout callout-warn !py-2.5 text-[12.5px]"><AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />{warning}</p>)}
                <div ref={basis}><CalculationBasis result={result} legMeta={"legMeta" in built ? built.legMeta : undefined} defaultOpen /></div>
              </div>
              {moreBelow && (
                <button type="button" onClick={() => details.current?.scrollTo({ top: basisBelow ? basis.current!.offsetTop - 12 : details.current.scrollTop + details.current.clientHeight * 0.8, behavior: "smooth" })}
                  className="absolute inset-x-0 bottom-0 hidden justify-center bg-gradient-to-t from-white via-white/90 to-transparent pb-2.5 pt-10 lg:flex">
                  <span className="flex items-center gap-1 rounded-full bg-white px-3 py-1 text-[12.5px] font-semibold text-maroon-700 shadow-sm ring-1 ring-stone-200"><ChevronDown size={14} aria-hidden="true" /> {basisBelow ? "See how this was calculated" : "More"}</span>
                </button>
              )}
              </div>
            )}
            <div className="grid shrink-0 gap-2 border-t border-stone-200 p-4 sm:grid-cols-2">
              <button type="button" className="btn btn-primary sm:col-span-2" disabled={!result} onClick={() => save(false)}><Save size={16} aria-hidden="true" /> {editing ? "Update shipment" : "Save to shipments"}</button>
              {!editing && <button type="button" className="btn btn-secondary" disabled={!result} onClick={() => save(true)}><Plus size={15} aria-hidden="true" /> Save, add another</button>}
              <button type="button" className={cx("btn btn-ghost", editing && "sm:col-span-2")} onClick={() => { setForm(initialForm(settings.businessUnits[0] ?? "Operations")); setEditing(null); setMissing({ ref: false, date: false }); }}><RotateCcw size={15} aria-hidden="true" /> Reset</button>
            </div>
          </div>
          {result && !fuelBased && form.origin && form.destination && hasCoords(form.origin) && hasCoords(form.destination) && (form.mode === "road" || form.mode === "rail") && (
            <Link prefetch={false} href={compareHref!} onClick={() => saveHandoff({ from: form.origin, to: form.destination, tonnes })} className="mt-3 flex shrink-0 items-center justify-between gap-3 rounded-xl border border-dashed border-maroon-300 bg-maroon-50/60 px-4 py-3 text-[13.5px] font-semibold text-maroon-800 transition hover:bg-maroon-50">
              Could another mode be cleaner? Compare door to door <ArrowLeftRight size={16} aria-hidden="true" />
            </Link>
          )}
        </aside>
      </div>

      <Modal open={!!duplicate} onClose={() => setDuplicate(null)} title={`${duplicate?.existing.ref} is already saved`} footer={duplicate && <>
        <button type="button" className="btn btn-ghost" onClick={() => setDuplicate(null)}>Cancel</button>
        <button type="button" className="btn btn-secondary" onClick={() => { commit({ ...duplicate.record }, duplicate.again); setDuplicate(null); }}>Keep both</button>
        <button type="button" className="btn btn-primary" onClick={() => { commit(duplicate.record, duplicate.again, duplicate.existing); setDuplicate(null); }}>Update the saved shipment</button>
      </>}>
        {duplicate && (
          <div className="grid gap-3 text-[14px] text-grey-700">
            <p>A shipment with this reference was saved on {formatDate(duplicate.existing.date)}: {duplicate.existing.origin.label} → {duplicate.existing.destination.label}.</p>
            <p>Update it with this calculation, so the reference stays linked to one shipment, or keep both as separate shipments.</p>
          </div>
        )}
      </Modal>
    </div>
  );
}
