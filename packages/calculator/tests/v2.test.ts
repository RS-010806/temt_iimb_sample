import { describe, expect, it } from "vitest";
import {
  calculateHub, calculateLeg, calculateShipment, CalculationError, estimateLandDistanceKm, FACTORS, getPort, greatCircleKm, landPathKm, legInputSchema, PORTS,
  EV_ENERGY_PROXY_KWH_PER_TKM, FUELS, INDIA_ELECTRIC_TRUCKS, INDIA_GRID_KG_PER_KWH, RAIL_FACTORS, ROAD_CLASSES, ROAD_FACTORS, seaRoute, shipmentInputSchema, suggestTradeLane, VESSELS,
} from "../src/index.js";

describe("GLEC v3.3 Indian values", () => {
  // GLEC Framework v3.3, Table 13 (Indian road), Delhi → Bengaluru, 1 t.
  it("uses GLEC v3.3 Table 13 for Indian road freight", () => {
    const leg = calculateLeg({ mode: "road", tonnes: 1, distanceKm: 2126.845, vehicleClass: "gvw-5-12", fuel: "diesel" }, "temt");
    expect(leg.wttKg).toBeCloseTo(2126.845 * 0.0258, 6);
    expect(leg.ttwKg).toBeCloseTo(2126.845 * 0.0858, 6);
    expect(leg.factor.source).toBe("glec-3.3");
    const wtw = (cls: keyof typeof ROAD_FACTORS.temt, fuel: "diesel" | "petrol" | "cng") => { const f = ROAD_FACTORS.temt[cls]![fuel]!; return Math.round((f.wtt + f.ttw) * 10000) / 10; };
    expect([wtw("gvw-3.5", "diesel"), wtw("gvw-3.5", "petrol"), wtw("gvw-3.5", "cng")]).toEqual([299, 384.2, 428.9]);
    expect([wtw("gvw-3-5", "diesel"), wtw("gvw-3-5", "cng"), wtw("gvw-5-12", "diesel"), wtw("gvw-5-12", "cng")]).toEqual([191.4, 246.9, 111.6, 161.6]);
    expect([wtw("gvw-12-20", "diesel"), wtw("gvw-12-20", "cng"), wtw("gvw-20-30", "diesel"), wtw("gvw-30-50", "diesel"), wtw("trailer-30-60", "diesel")]).toEqual([90.3, 74, 73.5, 57.4, 53]);
    expect(ROAD_CLASSES.find((item) => item.id === "gvw-3.5")).toMatchObject({ loadFactor: 0.841, emptyRunning: 0.11 });
  });

  it("uses GLEC v3.3's Indian rail value (11.1 g CO2e/t-km)", () => {
    const leg = calculateLeg({ mode: "rail", tonnes: 1, distanceKm: 1994.288 }, "temt");
    expect(leg.wttKg).toBeCloseTo(1994.288 * 0.0096, 6);
    expect(leg.ttwKg).toBeCloseTo(1994.288 * 0.0015, 6);
    expect(leg.factor.source).toBe("glec-3.3");
  });

  it("uses GLEC v3.3's Indian domestic air value and GLEC Table 1 for international flights, both with the 95 km allowance", () => {
    const leg = calculateLeg({ mode: "air", tonnes: 2, distanceKm: 1000, airScope: "domestic", airService: "freighter" });
    expect(leg.distanceKm).toBe(1095);
    expect(leg.wtwKg).toBeCloseTo(2 * 1095 * (0.216 + 1.043), 6);
    expect(RAIL_FACTORS.temt.source).toBe("glec-3.3");
    const abroad = calculateLeg({ mode: "air", tonnes: 2, distanceKm: 1000, airScope: "international" }, "temt");
    // International: GLEC v3.3 Table 1, aircraft type unknown, excluding the DAF, on great-circle + 95 km.
    expect(abroad.distanceKm).toBe(1095);
    expect(abroad.wtwKg).toBeCloseTo(2 * 1095 * (0.227 + 1.096), 6);
    const longHaul = calculateLeg({ mode: "air", tonnes: 2, distanceKm: 5000, airScope: "international" }, "temt");
    expect(longHaul.distanceKm).toBe(5095);
    expect(longHaul.wtwKg).toBeCloseTo(2 * 5095 * (0.136 + 0.653), 6);
    expect(longHaul.factor.ref).toMatch(/long-haul/);
  });

  it("applies the production refrigeration uplift and courier constants", () => {
    const plain = calculateLeg({ mode: "road", tonnes: 5, distanceKm: 400, vehicleClass: "gvw-12-20" }, "temt");
    const reefer = calculateLeg({ mode: "road", tonnes: 5, distanceKm: 400, vehicleClass: "gvw-12-20", refrigerated: true }, "temt");
    expect(reefer.wtwKg / plain.wtwKg).toBeCloseTo(1.21, 10);
    const mid = calculateLeg({ mode: "road", tonnes: 1, distanceKm: 100, courierLeg: "mid" }, "temt");
    expect(mid.wtwKg).toBeCloseTo(100 * (0.063 + 0.019), 10);
    // Hubs use the global GLEC v3.3 defaults in both sets.
    expect(calculateHub({ type: "transshipment", tonnes: 2 }, "temt").wtwKg).toBeCloseTo(2.4, 10);
  });
});

describe("worked examples from the TCI–IIMB carbon accounting course", () => {
  // HCV, 18 t, Bengaluru → Mumbai, 990 km.
  it("distance-based method with a supplied intensity", () => {
    const leg = calculateLeg({ mode: "road", tonnes: 18, distanceKm: 990, customFactor: { label: "Course example", wtt: 0, ttw: 0.0485 } });
    expect(leg.wtwKg).toBeCloseTo(864.27, 2);
    expect(leg.dataQuality).toBe("primary");
  });

  it("fuel-based method agrees with the course's 842.3 kg within 1% using GLEC Indian diesel", () => {
    const leg = calculateLeg({ mode: "road", method: "fuel", tonnes: 18, distanceKm: 990, fuelId: "diesel", fuelQuantity: 315, fuelUnit: "l" });
    expect(leg.ttwKg).toBeCloseTo(315 * 0.83 * 3.24, 6);
    expect(Math.abs(leg.ttwKg - 842.3) / 842.3).toBeLessThan(0.01);
    expect(leg.wtwKg).toBeCloseTo(315 * 0.83 * 4.21, 6);
    expect(leg.dataQuality).toBe("primary");
  });
});

describe("GLEC v3.3 defaults within TEMT's factors", () => {
  it("matches the v1 published container factor", () => {
    const sea = calculateLeg({ mode: "sea", tonnes: 10, distanceKm: 1000, seaBasis: "lane", tradeLane: "intra-me-india" });
    expect(sea.wtwKg / 10000).toBeCloseTo(FACTORS["ocean-container"].kgCO2ePerTonneKm, 8);
    expect(sea.factor.source).toBe("glec-3.3");
  });

  it("applies the sea distance adjustment only to estimated shortest routes on GLEC vessel values", () => {
    const vesselId = VESSELS.find((vessel) => vessel.type === "Ferry Ro-Pax" && vessel.size.startsWith("0–1,999"))!.id;
    const shortest = calculateLeg({ mode: "sea", tonnes: 1000, distanceKm: 2000, seaBasis: "vessel", vesselId });
    const actual = calculateLeg({ mode: "sea", tonnes: 1000, distanceKm: 2000, seaBasis: "vessel", vesselId, distanceBasis: "actual" });
    expect(shortest.wtwKg / actual.wtwKg).toBeCloseTo(1.15, 10);
    expect(actual.wtwKg).toBeCloseTo(1000 * 2000 * (96.6 + 453.0) / 1000, 6);
  });

  it("names the fuels a vehicle class has when another is asked for", () => {
    expect(() => calculateLeg({ mode: "road", tonnes: 5, distanceKm: 100, vehicleClass: "gvw-30-50", fuel: "petrol" })).toThrow(CalculationError);
  });

  it("publishes every road class with a diesel factor and its operating assumptions", () => {
    expect(ROAD_CLASSES).toHaveLength(7);
    for (const item of ROAD_CLASSES) {
      expect(ROAD_FACTORS.temt[item.id]?.diesel).toBeDefined();
      expect(item.loadFactor).toBeGreaterThan(0.6);
    }
  });
});

describe("electric vehicles, fuel allocation and hubs", () => {
  it("uses measured electricity with the CEA grid factor and zero tank-to-wheel", () => {
    const leg = calculateLeg({ mode: "road", fuel: "electric", tonnes: 1, distanceKm: 80, vehicleClass: "gvw-3.5", energyKwh: 24 });
    expect(leg.method).toBe("energy");
    expect(leg.ttwKg).toBe(0);
    expect(leg.wtwKg).toBeCloseTo(24 * 0.907, 10);
    expect(leg.dataQuality).toBe("primary");
  });

  it("estimates electric trucks with GLEC v3.3's Indian values and marks them as default data", () => {
    // Table 13a WTW intensities: <3.5 t 138.3, 18.5 t 77.1, articulated 55 t 38.7 g CO2e/t-km.
    const light = calculateLeg({ mode: "road", fuel: "electric", tonnes: 1, distanceKm: 80, vehicleClass: "gvw-3.5" });
    expect(light.wtwKg).toBeCloseTo(80 * 0.1383, 2);
    const medium = calculateLeg({ mode: "road", fuel: "electric", tonnes: 10, distanceKm: 100, vehicleClass: "gvw-12-20" });
    expect(medium.wtwKg).toBeCloseTo(1000 * 0.0771, 1);
    expect(medium.dataQuality).toBe("default");
    expect(medium.warnings[0]).toMatch(/GLEC v3\.3's Indian default/);
    const trailer = calculateLeg({ mode: "road", fuel: "electric", tonnes: 30, distanceKm: 500, vehicleClass: "trailer-30-60" });
    expect(trailer.wtwKg / trailer.tonneKm * 1000).toBeCloseTo(38.7, 1);
    // A renewable supply contract scales the same energy.
    const green = calculateLeg({ mode: "road", fuel: "electric", tonnes: 10, distanceKm: 100, vehicleClass: "gvw-12-20", gridKgPerKwh: 0 });
    expect(green.wtwKg).toBe(0);
  });

  it("allocates shared fuel and rejects out-of-range shares", () => {
    const leg = calculateLeg({ mode: "road", method: "fuel", tonnes: 4, fuelId: "diesel", fuelQuantity: 100, fuelUnit: "kg", allocationShare: 0.25 });
    expect(leg.ttwKg).toBeCloseTo(25 * 3.24, 10);
    expect(() => calculateLeg({ mode: "road", method: "fuel", tonnes: 4, fuelId: "cng", fuelQuantity: 10, fuelUnit: "l" })).toThrow(/kilograms/);
    expect(() => calculateLeg({ mode: "road", method: "fuel", tonnes: 4, fuelId: "diesel", fuelQuantity: 10, allocationShare: 1.5 })).toThrow(CalculationError);
  });

  it("calculates GLEC v3.3 hub operations per tonne and per container", () => {
    expect(calculateHub({ type: "transshipment", tonnes: 10 }).wtwKg).toBeCloseTo(12, 10);
    expect(calculateHub({ type: "warehouse", tonnes: 2, condition: "mixed" }).wtwKg).toBeCloseTo(100, 10);
    expect(calculateHub({ type: "container-terminal", containers: 3 }).wtwKg).toBeCloseTo(34.2, 10);
    expect(() => calculateHub({ type: "container-terminal", tonnes: 3 })).toThrow(/Containers handled/);
  });
});

describe("transport chains", () => {
  it("sums legs and hubs, reports intensity and the weakest data quality", () => {
    const result = calculateShipment({
      legs: [
        { mode: "road", tonnes: 12, distanceKm: 40, vehicleClass: "gvw-5-12" },
        { mode: "rail", tonnes: 12, distanceKm: 1200 },
        { mode: "road", method: "fuel", tonnes: 12, distanceKm: 30, fuelId: "diesel", fuelQuantity: 20, fuelUnit: "l" },
      ],
      hubs: [{ type: "container-terminal", containers: 1 }, { type: "container-terminal", containers: 1 }],
    });
    const legSum = result.legs.reduce((sum, leg) => sum + leg.wtwKg, 0);
    expect(result.wtwKg).toBeCloseTo(legSum + 22.8, 8);
    expect(result.hubKg).toBeCloseTo(22.8, 10);
    expect(result.distanceKm).toBe(1270);
    expect(result.dataQuality).toBe("default");
    expect(result.kgPerTonne).toBeCloseTo(result.wtwKg / 12, 10);
    expect(result.intensityG).toBeCloseTo(result.wtwKg / result.tonneKm * 1000, 10);
  });

  it("validates API inputs", () => {
    expect(legInputSchema.safeParse({ mode: "road", tonnes: 1, distanceKm: 10, vehicleClass: "gvw-3.5" }).success).toBe(true);
    expect(legInputSchema.safeParse({ mode: "truck", tonnes: 1 }).success).toBe(false);
    expect(shipmentInputSchema.safeParse({ legs: [] }).success).toBe(false);
    expect(() => calculateShipment({ legs: [] })).toThrow(CalculationError);
  });
});

describe("land distances", () => {
  const p = (lat: number, lon: number) => ({ lat, lon });
  // Road distances on OpenStreetMap (OSRM, car) between 40 random pairs of test cities that were not used to build
  // TEMT's road hubs, away from the borders (scripts/build-road-data.py): from lat, from lon, to lat, to lon, km.
  const ROUTES: [number, number, number, number, number][] = [
    [22.567, 70.4177, 23.3847, 79.7442, 1134.6], // Dhrol–Kaimori
    [17.5011, 78.4582, 28.9948, 77.0194, 1568.4], // Quthbullapur–Sonipat
    [12.5223, 76.8975, 11.5978, 75.5814, 232.8], // Mandya–Badagara
    [24.4595, 74.8662, 21.3373, 71.3035, 666.7], // Nimach–Savarkundla
    [8.9558, 76.6739, 31.7119, 76.9327, 2995.0], // Elampalloor–Mandi
    [21.8167, 83.9167, 28.7225, 78.2844, 1175.1], // Brajarajnagar–Hasanpur
    [25.6199, 75.2761, 23.3847, 79.7442, 689.9], // Jahazpur–Kaimori
    [20.7072, 81.5487, 13.0033, 80.1961, 1112.6], // Dhamtari–Saint Thomas Mount
    [22.6152, 84.5021, 12.5223, 76.8975, 1736.6], // Simdega–Mandya
    [15.8239, 80.3522, 21.229, 79.2398, 780.0], // Chirala–Kanhan
    [18.7928, 78.2767, 28.3255, 76.7786, 1434.3], // Amur–Pataudi
    [30.3745, 75.5487, 24.4595, 74.8662, 910.7], // Barnala–Nimach
    [17.6671, 82.6124, 11.5978, 75.5814, 1242.9], // Narsipatnam–Badagara
    [16.9604, 82.2381, 25.5563, 84.6633, 1423.3], // Kakinada–Arrah
    [13.0033, 80.1961, 8.9558, 76.6739, 686.0], // Saint Thomas Mount–Elampalloor
    [29.979, 76.5825, 28.98, 79.4, 357.1], // Pehowa–Rudrapur
    [28.7225, 78.2844, 25.6199, 75.2761, 554.4], // Hasanpur–Jahazpur
    [30.6709, 76.3019, 20.9167, 86.45, 1801.4], // Gobindgarh–Dhamanagar
    [18.4652, 78.8689, 10.8746, 75.9855, 1110.3], // Vemalwada–Thirunavaya
    [22.567, 70.4177, 23.963, 86.8029, 2039.2], // Dhrol–Jamtara
    [23.6356, 86.1671, 20.9333, 77.75, 1116.6], // Chas–Amravati
    [23.3847, 79.7442, 12.5223, 76.8975, 1527.3], // Kaimori–Mandya
    [10.8746, 75.9855, 20.9167, 86.45, 1896.5], // Thirunavaya–Dhamanagar
    [19.2637, 75.7501, 15.8239, 80.3522, 755.6], // Gevrai–Chirala
    [21.229, 79.2398, 13.5528, 76.0116, 1137.3], // Kanhan–Kadur
    [21.8167, 83.9167, 20.9167, 86.45, 393.0], // Brajarajnagar–Dhamanagar
    [8.9558, 76.6739, 20.7072, 81.5487, 1809.8], // Elampalloor–Dhamtari
    [20.7072, 81.5487, 10.9167, 79.8333, 1403.1], // Dhamtari–Karaikal
    [16.9604, 82.2381, 23.4067, 76.7098, 1246.4], // Kakinada–Shujalpur
    [23.963, 86.8029, 16.9604, 82.2381, 1129.8], // Jamtara–Kakinada
    [21.229, 79.2398, 28.4662, 79.3066, 995.4], // Kanhan–Fatehganj West
    [9.8256, 78.2579, 20.9167, 86.45, 1838.1], // Tiruppuvanam–Dhamanagar
    [20.4143, 72.8324, 25.6199, 75.2761, 777.3], // Nani Daman–Jahazpur
    [14.4669, 75.9269, 10.8746, 75.9855, 543.6], // Davangere–Thirunavaya
    [20.7072, 81.5487, 23.6356, 86.1671, 735.6], // Dhamtari–Chas
    [18.7928, 78.2767, 32.5553, 76.1265, 2020.8], // Amur–Chamba
    [24.4801, 72.7819, 13.0033, 80.1961, 1879.0], // Abu Road–Saint Thomas Mount
    [15.275, 73.9579, 28.4662, 79.3066, 1902.5], // Madgaon–Fatehganj West
    [20.7072, 81.5487, 11.4601, 78.1864, 1379.9], // Dhamtari–Rasipuram
    [24.7969, 85.0038, 20.9167, 86.45, 621.0], // Gaya–Dhamanagar
  ];

  it("matches actual road routes: median within 2%, 9 in 10 within 7%", () => {
    const errors = ROUTES.map(([la, lo, lb, lob, km]) => Math.abs(estimateLandDistanceKm("road", p(la, lo), p(lb, lob)) / km - 1)).sort((x, y) => x - y);
    expect(errors[Math.floor(errors.length / 2)]).toBeLessThan(0.02);
    expect(errors[Math.floor(errors.length * 0.9)]).toBeLessThan(0.07);
    expect(errors.at(-1)).toBeLessThan(0.12);
  });

  it("keeps trips within India: Patna–Siliguri avoids Nepal, Kolkata–Agartala goes round Bangladesh", () => {
    expect(estimateLandDistanceKm("road", p(25.5941, 85.1376), p(26.7271, 88.3953))).toBeGreaterThan(430);
    expect(estimateLandDistanceKm("road", p(22.5626, 88.363), p(23.8315, 91.2868))).toBeGreaterThan(1400);
  });

  it("routes North-East trips through the Siliguri corridor", () => {
    const direct = greatCircleKm(p(22.5626, 88.363), p(26.1844, 91.7458));
    expect(landPathKm(p(22.5626, 88.363), p(26.1844, 91.7458))).toBeGreaterThan(direct * 1.4);
    expect(landPathKm(p(26.1844, 91.7458), p(25.5788, 91.8933))).toBeCloseTo(greatCircleKm(p(26.1844, 91.7458), p(25.5788, 91.8933)), 6);
  });
});

describe("sea routing", () => {
  const nm = (from: string, to: string) => seaRoute(from, to)!.nauticalMiles;
  it("routes Indian coastal voyages around Sri Lanka", () => {
    expect(nm("in-jawaharlal-nehru", "in-chennai")).toBeGreaterThan(1350);
    expect(nm("in-jawaharlal-nehru", "in-chennai")).toBeLessThan(1600);
    expect(nm("in-v-o-chidambaranar", "in-chennai")).toBeGreaterThan(600);
    expect(nm("in-cochin", "in-jawaharlal-nehru")).toBeLessThan(620);
  });

  it("matches the official Distances Between Ports (NGA Pub. 151) within 5%", () => {
    const REFERENCE: [string, string, number][] = [
      ["in-mumbai", "in-syama-prasad-mookerjee", 2128], ["in-mumbai", "in-chennai", 1482], ["in-mumbai", "in-mormugao", 235], ["in-mumbai", "lk-colombo", 895],
      ["in-mumbai", "sg-singapore", 2441], ["in-mumbai", "za-durban", 3826], ["in-mumbai", "ke-mombasa", 2400], ["in-mumbai", "in-cochin", 585],
      ["in-chennai", "in-syama-prasad-mookerjee", 769], ["in-chennai", "lk-colombo", 611], ["in-chennai", "in-visakhapatnam", 332], ["in-chennai", "sg-singapore", 1583],
      ["in-chennai", "in-kakinada", 276], ["in-cochin", "in-mormugao", 365], ["in-cochin", "sg-singapore", 1853], ["in-cochin", "lk-colombo", 318],
      ["lk-colombo", "in-syama-prasad-mookerjee", 1258], ["lk-colombo", "in-mormugao", 671], ["lk-colombo", "in-visakhapatnam", 880], ["lk-colombo", "za-durban", 3704],
      ["lk-colombo", "ke-mombasa", 2518], ["za-durban", "ke-mombasa", 1718],
    ];
    for (const [from, to, published] of REFERENCE) expect(Math.abs(nm(from, to) / published - 1), `${from}–${to}`).toBeLessThan(0.05);
  });

  it("produces plausible international distances", () => {
    expect(nm("in-jawaharlal-nehru", "ae-jebel-ali")).toBeGreaterThan(1000);
    expect(nm("in-jawaharlal-nehru", "ae-jebel-ali")).toBeLessThan(1250);
    expect(nm("in-jawaharlal-nehru", "nl-rotterdam")).toBeGreaterThan(5800);
    expect(nm("in-jawaharlal-nehru", "nl-rotterdam")).toBeLessThan(6700);
    expect(nm("in-chennai", "sg-singapore")).toBeGreaterThan(1450);
    expect(nm("in-chennai", "sg-singapore")).toBeLessThan(1750);
  });

  it("connects every port and stays within 3.5 times the great-circle distance (peninsula voyages are the longest)", () => {
    const home = getPort("in-jawaharlal-nehru")!;
    for (const port of PORTS) {
      if (port.id === home.id) continue;
      const route = seaRoute(home.id, port.id);
      expect(route, port.id).toBeDefined();
      expect(route!.km).toBeGreaterThanOrEqual(greatCircleKm(home, port) - 1e-6);
      expect(route!.km / greatCircleKm(home, port), port.id).toBeLessThan(3.5);
    }
    expect(seaRoute("in-mumbai", "in-mumbai")).toBeUndefined();
    expect(seaRoute("in-mumbai", "xx-nowhere")).toBeUndefined();
  });
});

describe("container trade lane from the route", () => {
  it("picks the published GLEC lane for Indian voyages", () => {
    expect(suggestTradeLane("IN", "NL")).toBe("europe-me-india");
    expect(suggestTradeLane("CN", "IN")).toBe("asia-me-india");
    expect(suggestTradeLane("IN", "IN")).toBe("intra-me-india");
    expect(suggestTradeLane("IN", "AE")).toBe("intra-me-india");
    expect(suggestTradeLane("IN", "US")).toBe("industry-average");
    expect(suggestTradeLane("SG", "IT")).toBe("asia-med");
    expect(suggestTradeLane("in", "ke")).toBe("asia-africa");
    expect(suggestTradeLane(undefined, "NL")).toBe("intra-me-india");
  });
});

describe("electric trucks on GLEC v3.3 Table 13a", () => {
  it("uses only published Table 13a rows, with tank-to-wheel zero and no diesel values", () => {
    // Heavy rigid classes take the nearest published row; nothing is derived from diesel.
    expect(INDIA_ELECTRIC_TRUCKS["gvw-20-30"]).toMatchObject({ row: "Rigid truck 18.5 t GVW", wtwG: 77.1, nearest: true });
    expect(INDIA_ELECTRIC_TRUCKS["gvw-30-50"]).toMatchObject({ row: "Articulated truck 55 t GVW", wtwG: 38.7, nearest: true });
    for (const item of ROAD_CLASSES) expect(INDIA_ELECTRIC_TRUCKS[item.id]).toBeDefined();
    // Every class reproduces its published intensity exactly at the Indian grid factor.
    for (const [id, truck] of Object.entries(INDIA_ELECTRIC_TRUCKS)) expect(EV_ENERGY_PROXY_KWH_PER_TKM[id as keyof typeof INDIA_ELECTRIC_TRUCKS]! * INDIA_GRID_KG_PER_KWH * 1000).toBeCloseTo(truck!.wtwG, 6);
  });

  it("gives the mentor's 1,000 t-km check: 138.3 kg, all well-to-tank", () => {
    const leg = calculateLeg({ mode: "road", fuel: "electric", method: "energy", tonnes: 1, distanceKm: 1000, vehicleClass: "gvw-3.5" });
    expect(leg.ttwKg).toBe(0);
    expect(leg.wttKg).toBeCloseTo(138.3, 6);
    expect(leg.factor).toMatchObject({ wtt: 0.907, ttw: 0, unit: "kg CO₂e/kWh", source: "glec-3.3" });
    expect(leg.trace.join(" ")).toMatch(/0\.132 kWh\/t-km at the vehicle/);
    expect(leg.trace.join(" ")).toMatch(/Tank-to-wheel: 0 kg/);
    // 1,000 t-km × 0.132 kWh × 1.10 charging loss × 1.05 distance × 0.907 kg/kWh.
    expect(1000 * 0.132 * 1.1 * 1.05 * 0.907).toBeCloseTo(leg.wttKg, 0);
  });
});
