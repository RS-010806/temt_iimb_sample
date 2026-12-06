"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, ChevronDown, Lightbulb } from "lucide-react";
import { INDIA_ELECTRIC_TRUCKS, RAIL_FACTORS, ROAD_CLASSES, ROAD_FACTORS, VESSELS, type RoadClassId, type ShipmentResult } from "@temt/calculator";
import { emissionsText, fmt } from "@/lib/format";
import { cx } from "../ui";

/** The six levers of the TCI–IIMB Lab's decarbonisation framework. */
type Lever = "Distance" | "Mode" | "Equipment" | "Fuel" | "Load" | "Operation";
const LEVER_STYLE: Record<Lever, string> = {
  Distance: "bg-sky-50 text-sky-800", Mode: "bg-emerald-50 text-emerald-800", Equipment: "bg-stone-100 text-grey-800",
  Fuel: "bg-amber-50 text-amber-800", Load: "bg-violet-50 text-violet-800", Operation: "bg-rose-50 text-rose-800",
};

interface Strategy { lever: Lever; title: string; body: string; savingKg?: number; example?: string; href?: string; linkLabel?: string }

/** Indian electric trucks for each class, with the Lab's worked payback where it has one. */
const EV_MODELS: Record<RoadClassId, string> = {
  "gvw-3.5": "Tata Ace EV, Mahindra ZEO. In the Lab's worked example a Tata Ace EV pays back its extra cost in 3.8 years.",
  "gvw-3-5": "Eicher Pro 2055 EV, Mahindra Veero EV, Switch IeV4. In the Lab's worked example the Eicher Pro 2055 EV pays back in 4.7 years.",
  "gvw-5-12": "Tata Ultra T.7, E.9 and E.12 electric.",
  "gvw-12-20": "Ashok Leyland BOSS 14T and 19T EV.",
  "gvw-20-30": "Tata Prima E.28K electric rigid truck.",
  "gvw-30-50": "Tata Prima E.55S, Ashok Leyland AVTR 55T EV, IPLTech (Montra) Rhino 5536/5538.",
  "trailer-30-60": "Tata Prima E.55S, Ashok Leyland AVTR 55T EV, IPLTech (Montra) Rhino 5536/5538. In the Lab's worked example the Rhino pays back in 8 years at 7,500 km a month.",
};

export interface StrategyInput {
  mode: "road" | "courier" | "rail" | "air" | "sea" | "iww";
  result: ShipmentResult;
  vehicleClass?: RoadClassId;
  roadFuel?: string;
  vesselId?: string;
  electric?: boolean;
  compareHref?: string;
}

function build({ mode, result, vehicleClass, roadFuel, vesselId, electric, compareHref }: StrategyInput): Strategy[] {
  const total = result.wtwKg;
  const tkm = result.tonneKm;
  const list: Strategy[] = [];
  const perTkm = tkm > 0 ? total / tkm : 0;
  const atIntensity = (gPerTkm: number) => (tkm > 0 ? Math.max(0, total - (gPerTkm / 1000) * tkm) : undefined);

  if (mode === "road" && vehicleClass && !electric) {
    const ev = INDIA_ELECTRIC_TRUCKS[vehicleClass];
    if (ev) list.push({ lever: "Fuel", title: "Switch this truck to electric", savingKg: atIntensity(ev.wtwG),
      body: `An electric truck of this class emits ${fmt(ev.wtwG, 1)} g CO₂e per tonne-km on Indian grid power (GLEC v3.3 Table 13a), against ${fmt(perTkm * 1000, 1)} g now. On renewable power it falls close to zero.`,
      example: EV_MODELS[vehicleClass] });
    const cng = ROAD_FACTORS.temt[vehicleClass]?.cng;
    if (cng && roadFuel === "diesel") {
      const g = (cng.wtt + cng.ttw) * 1000;
      if (g < perTkm * 1000) list.push({ lever: "Fuel", title: "Run this class on CNG", savingKg: atIntensity(g), body: `GLEC v3.3 puts a CNG truck of this class at ${fmt(g, 1)} g CO₂e per tonne-km. For long haul, LNG trucks cut CO₂ by 10–20% and travel 800–1,200 km per fill.` });
    } else if (roadFuel === "diesel") {
      list.push({ lever: "Fuel", title: "LNG for long-haul trucks", savingKg: total * 0.1, body: "LNG trucks cut CO₂ by 10–20% against diesel, and NOx and particulates by far more, with a range of 800–1,200 km. Stations are still few, so they suit fixed corridors. Saving shown at the low end, 10%." });
    }
  }
  if ((mode === "road" || mode === "courier") && result.distanceKm >= 300) {
    const rail = (RAIL_FACTORS.temt.wtt + RAIL_FACTORS.temt.ttw) * 1000;
    list.push({ lever: "Mode", title: "Move the long haul by rail", savingKg: atIntensity(rail * 1.25),
      body: `Indian Railways averages ${fmt(rail, 1)} g CO₂e per tonne-km. For ${fmt(result.distanceKm, 0)} km, the saving shown sets aside 25% of the road emissions for trucks to and from the rail terminals; Compare modes calculates the door-to-door rail option for your places.`,
      example: "IKEA and Nestlé moved large volumes from road to rail and sea; DB Schenker and DHL combine rail, sea and road.", href: compareHref, linkLabel: "Compare door to door" });
  }
  if (mode === "road" && vehicleClass) {
    const order = ROAD_CLASSES.map((item) => item.id);
    const fuel = (roadFuel === "cng" || roadFuel === "petrol" ? roadFuel : "diesel") as "diesel" | "cng" | "petrol";
    const bigger = order.slice(order.indexOf(vehicleClass) + 1).map((id) => ({ id, f: ROAD_FACTORS.temt[id]?.[fuel] })).find((item) => item.f);
    if (bigger?.f && !electric) {
      const g = (bigger.f.wtt + bigger.f.ttw) * 1000;
      const label = ROAD_CLASSES.find((item) => item.id === bigger.id)!;
      list.push({ lever: "Load", title: "Consolidate loads into a bigger truck", savingKg: atIntensity(g),
        body: `Pooling consignments into a ${label.label.toLowerCase()} (${label.gvw}) cuts emissions to ${fmt(g, 1)} g CO₂e per tonne-km, because a full larger truck carries each tonne with less fuel. Packaging that fills the truck better works the same way.`,
        example: "Unilever and CHEP share truck capacity with other shippers; IKEA's flat packs and P&G's pallet design fit more cargo per trip." });
    }
    list.push({ lever: "Operation", title: "Cut empty running and idling", savingKg: total * 0.05,
      body: `Indian trucks of this class run ${fmt((ROAD_CLASSES.find((item) => item.id === vehicleClass)!.emptyRunning) * 100, 1)}% of their kilometres empty (GLEC v3.3 Table 13). Return loads from freight platforms, eco-driving and telematics save 5–10% of fuel in fleet programmes; the saving shown uses 5%.`,
      example: "Scania and Volvo driver coaching: 5–10% fuel savings; Uber Freight and Convoy match return loads." });
  }
  if (mode === "courier") {
    const ev = INDIA_ELECTRIC_TRUCKS["gvw-3.5"]!;
    list.push({ lever: "Fuel", title: "Electric vehicles for first and last mile", body: `Small electric trucks emit ${fmt(ev.wtwG, 1)} g CO₂e per tonne-km on Indian grid power and suit short city runs from the hub. Amazon (with Rivian) and DHL run large electric delivery fleets.`, example: EV_MODELS["gvw-3.5"] });
    list.push({ lever: "Load", title: "Consolidate at the hub", body: "Fewer, fuller line-haul trucks between hubs cut emissions per parcel; pooling with other shippers raises fill rates further." });
  }
  if (mode === "road" && electric) {
    list.push({ lever: "Fuel", title: "Charge on renewable power", savingKg: total * 0.9, body: "All of an electric truck's emissions come from producing the electricity. Rooftop solar or a green power contract cuts them sharply: enter your supplier's emission factor in place of the grid average to see the result. Saving shown at 90%." });
  }
  if (mode === "rail") {
    list.push({ lever: "Fuel", title: "Choose electric traction and green power", body: "Indian Railways has electrified almost all of its broad-gauge network, so most rail emissions now come from producing the electricity. Renewable power for traction and energy efficiency cut them further." });
    list.push({ lever: "Distance", title: "Shorten the road legs to the railhead", body: "Use the nearest goods shed, private siding or container depot, and electric trucks for first and last mile, so the low-emission rail leg covers most of the distance." });
  }
  if (mode === "air") {
    const sea = 15, rail = (RAIL_FACTORS.temt.wtt + RAIL_FACTORS.temt.ttw) * 1000;
    list.push({ lever: "Mode", title: "Ship by sea or rail when time allows", savingKg: atIntensity(sea), body: `This flight emits ${fmt(perTkm * 1000, 0)} g CO₂e per tonne-km; a container ship 10–20 g, by size, and Indian rail ${fmt(rail, 1)} g. Planning stock earlier moves most of the cargo off aircraft. Saving shown at 15 g per tonne-km.`, href: compareHref, linkLabel: "Compare modes" });
    list.push({ lever: "Fuel", title: "Sustainable aviation fuel (SAF)", body: "SAF blended into jet fuel cuts life-cycle emissions; carriers offer SAF programmes for cargo customers. Aircraft design improvements and operational efficiency add to it." });
    list.push({ lever: "Load", title: "Consolidate shipments", body: "Fewer, fuller consignments on direct flights avoid extra take-offs and transfers." });
  }
  if (mode === "sea") {
    const vessel = VESSELS.find((item) => item.id === vesselId);
    const sameType = vessel ? VESSELS.filter((item) => item.type === vessel.type) : [];
    const next = vessel ? sameType[sameType.indexOf(vessel) + 1] : undefined;
    if (next && vessel) {
      const g = next.temtTtw !== undefined ? next.temtTtw * 1.2 * 1000 : next.glec ? (next.glec.wtt + next.glec.ttw) : undefined;
      const now = vessel.temtTtw !== undefined ? vessel.temtTtw * 1.2 * 1000 : vessel.glec ? (vessel.glec.wtt + vessel.glec.ttw) : undefined;
      if (g && now && g < now) list.push({ lever: "Equipment", title: "Use a larger vessel", savingKg: total * (1 - g / now), body: `A ${next.type.toLowerCase()} of ${next.size} emits ${fmt((1 - g / now) * 100, 0)}% less per tonne-km than ${vessel.size}.` });
    }
    list.push({ lever: "Operation", title: "Slow steaming and route optimisation", body: "Sailing slower and routing around weather and congestion cuts fuel per voyage; Maersk's voyage optimisation is one example." });
    list.push({ lever: "Fuel", title: "Alternative marine fuels", body: "Methanol, LNG and other lower-carbon fuels, plus shore power in port. Maersk operates container ships on green methanol." });
  }
  if (mode === "iww") list.push({ lever: "Equipment", title: "Larger, fuller barges", body: "Bigger vessels loaded in both directions emit less per tonne-km; plan return cargo on the waterway." });
  list.push({ lever: "Distance", title: "Shorter routes and nearer suppliers", savingKg: mode === "road" || mode === "courier" ? total * 0.05 : undefined,
    body: "Route planning, a distribution network with fewer, better-placed warehouses and sourcing closer to the plant all cut the distance freight travels. Every 5% shorter route saves 5% of these emissions.",
    example: "UPS ORION route optimisation; Unilever's European network redesign; Amazon's regional fulfilment centres." });
  return list.sort((a, b) => (b.savingKg ?? -1) - (a.savingKg ?? -1));
}

/** Ways to reduce this shipment's emissions, with the saving TEMT can calculate for each. */
export function Strategies(props: StrategyInput) {
  const [all, setAll] = useState(false);
  const list = build(props);
  const shown = all ? list : list.slice(0, 3);
  return (
    <section aria-labelledby="strategies-title" className="grid gap-3">
      <h3 id="strategies-title" className="flex items-center gap-2 text-[14px] font-bold"><Lightbulb size={16} className="text-maroon-600" aria-hidden="true" /> Ways to cut these emissions</h3>
      <ul className="grid gap-2.5">
        {shown.map((item) => (
          <li key={item.title} className="rounded-xl border border-stone-200 bg-white p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="text-[13.5px] font-bold leading-snug">{item.title}</p>
              <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold", LEVER_STYLE[item.lever])}>{item.lever}</span>
            </div>
            {item.savingKg !== undefined && item.savingKg > 0 && props.result.wtwKg > 0 && (
              <p className="num mt-1 text-[13px] font-semibold text-ok">{emissionsText(item.savingKg)} less ({fmt((item.savingKg / props.result.wtwKg) * 100, 0)}%) on this shipment</p>
            )}
            <p className="mt-1 text-[12.5px] leading-relaxed text-grey-700">{item.body}</p>
            {item.example && <p className="mt-1.5 text-[12px] leading-relaxed text-grey-500"><span className="font-semibold text-grey-600">In practice:</span> {item.example}</p>}
            {item.href && <Link prefetch={false} href={item.href} className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-semibold text-maroon-700 hover:underline">{item.linkLabel} <ArrowRight size={13} aria-hidden="true" /></Link>}
          </li>
        ))}
      </ul>
      {list.length > 3 && (
        <button type="button" onClick={() => setAll(!all)} className="flex items-center gap-1 justify-self-start text-[12.5px] font-semibold text-maroon-700" aria-expanded={all}>
          <ChevronDown size={14} className={cx("transition", all && "rotate-180")} aria-hidden="true" /> {all ? "Fewer ideas" : `All ${list.length} ideas, across the six levers`}
        </button>
      )}
      <p className="text-[11.5px] leading-relaxed text-grey-500">Levers from the TCI–IIMB Supply Chain Sustainability Lab's decarbonisation framework: distance, mode, equipment, fuel, load and operation. Savings are calculated with the same factors as your shipment; check cost, capacity and service before changing.</p>
    </section>
  );
}
