#!/usr/bin/env python3
"""
Builds TEMT's road distance data (packages/calculator/src/v2/road-hubs.ts) and checks it against actual road routes.

  python3 -I scripts/build-road-data.py <ne_50m_admin_0_countries.geojson> [cache_dir] [--no-check]

How the data is made
1. Hubs: cities from apps/web/public/data/geo/cities.json (GeoNames, population 20,000 or more), taken largest first
   and kept when at least 80 km from every hub already taken: 268 hubs covering every state (islands excluded).
2. Road distance between every pair of hubs: the route on OpenStreetMap's road network, from the OSRM routing
   engine (router.project-osrm.org, car profile; 21 table requests, each for up to 90 hubs).
3. Kept within India. OSRM would route some trips through Nepal (for example Patna to Siliguri) or Bangladesh (for
   example Kolkata to Agartala), which Indian lorries do not do. Every hub pair whose straight line passes within
   60 km of another country (Natural Earth 1:50m borders) is treated as at risk: each such pair up to 300 km apart
   is routed with its full track, and a track entering another country for 5 km or more is replaced by the
   shortest route through Indian waypoints: one waypoint (Siliguri, Purnia...), or a chain along the East–West
   corridor (Gorakhpur, Muzaffarpur, Purnia, Siliguri, Guwahati, then Jowai or Haflong for Tripura and Mizoram). Longer at-risk pairs take the
   shortest chain of these checked legs and of the hub pairs away from the borders.
4. Stored as the ratio of road distance to straight-line distance for each pair (one byte, on a log scale from
   0.5 to 8, so within 0.6%), with the straight line through the Siliguri corridor for the North-East.

How a trip is measured (packages/calculator/src/v2/geo.ts, roadDistanceKm): the ratio is read from the three hubs
nearest each end (nine pairs), weighted by closeness, and applied to the straight-line distance between the two
places.

The check: two sets of 80 test cities (random, taking each state in turn, at least 40 km apart; the second set at
least 15 km from the first). Every pair away from the borders is compared with its OSRM road distance; 30 pairs per
set near a border are compared with their route kept within India as above.

Every request to OSRM is cached in cache_dir (default .cache/road), so a rebuild sends none.
"""
import json
import math
import os
import random
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
from matplotlib.path import Path as Polygon
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parent.parent
CITIES = ROOT / "apps/web/public/data/geo/cities.json"
OUT = ROOT / "packages/calculator/src/v2/road-hubs.ts"
R = 6371.0088
HUB_SPACING_KM = 80
BORDER_RISK_KM = 60
CHECKED_LEG_KM = 300
RATIO_MIN, RATIO_MAX = 0.5, 8.0
SILIGURI = (26.72, 88.43)
GATEWAYS = {
    "Siliguri": (26.7271, 88.3953), "Guwahati": (26.1445, 91.7362), "Jowai": (25.4510, 92.2089), "Silchar": (24.8333, 92.7789),
    "Haflong": (25.1698, 93.0168), "Karimganj": (24.8649, 92.3592), "Dharmanagar": (24.3667, 92.1667), "Bongaigaon": (26.4766, 90.5583),
    "Purnia": (25.7771, 87.4753), "Muzaffarpur": (26.1209, 85.3647), "Gorakhpur": (26.7606, 83.3732), "Bahraich": (27.5743, 81.5953),
    "Bareilly": (28.367, 79.4304), "Haldwani": (29.2183, 79.513), "Kishanganj": (26.0982, 87.9456), "Malda": (25.0108, 88.1411),
    "Dalkhola": (25.8750, 87.8400), "Krishnanagar": (23.4058, 88.4906), "Imphal": (24.817, 93.9368), "Aizawl": (23.7271, 92.7176),
}
USER_AGENT = "distance-validation-script/1.0"


def gc(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * R * math.asin(min(1.0, math.sqrt(h)))


def north_east(p):
    return p[1] >= 89.6 and 21.9 <= p[0] <= 29.6


def land_path(a, b):
    """Straight-line path over land, through the Siliguri corridor when a trip enters or leaves the North-East (as in geo.ts)."""
    if north_east(a) != north_east(b):
        outside = b if north_east(a) else a
        if outside[1] < 89.6:
            return gc(a, SILIGURI) + gc(SILIGURI, b)
    return gc(a, b)


class Cache:
    def __init__(self, path):
        self.path = Path(path)
        self.data = json.loads(self.path.read_text()) if self.path.exists() else {}

    def get(self, key, fetch):
        if key not in self.data:
            self.data[key] = fetch()
            self.path.write_text(json.dumps(self.data))
        return self.data[key]


def osrm(url):
    for attempt in range(5):
        raw = subprocess.run(["curl", "-s", "--max-time", "120", "-A", USER_AGENT, url], capture_output=True, text=True).stdout
        try:
            result = json.loads(raw)
            if result.get("code") == "Ok":
                time.sleep(1.0)  # the public OSRM server asks for at most one request a second
                return result
        except json.JSONDecodeError:
            pass
        time.sleep(6 * (attempt + 1))
    raise RuntimeError("OSRM did not answer: " + raw[:200])


def table(points):
    url = "https://router.project-osrm.org/table/v1/driving/" + ";".join(f"{lon:.5f},{lat:.5f}" for lat, lon in points) + "?annotations=distance"
    return osrm(url)


class Borders:
    """Other countries' territory (Natural Earth 1:50m), for checking that a route stays in India."""

    def __init__(self, path):
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        self.polygons, edge_points = [], []
        for feature in data["features"]:
            code = feature["properties"].get("ADM0_A3")
            if code not in ("BGD", "NPL", "BTN", "PAK", "MMR", "CHN"):
                continue
            geometry = feature["geometry"]
            for polygon in geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]:
                ring = np.array(polygon[0])
                self.polygons.append((code, *ring.min(axis=0), *ring.max(axis=0), Polygon(ring)))
                for (x1, y1), (x2, y2) in zip(ring[:-1], ring[1:]):
                    steps = max(1, int(math.hypot(x2 - x1, y2 - y1) / 0.02))
                    edge_points += [(y1 + (y2 - y1) * s / steps, x1 + (x2 - x1) * s / steps) for s in range(steps)]
        rad = np.radians(np.array(edge_points))
        self.tree = cKDTree(self._xyz(rad[:, 0], rad[:, 1]))

    @staticmethod
    def _xyz(lat, lon):
        return np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], -1)

    def nearest_km(self, a, b):
        """Closest approach of the straight line from a to b to another country, in km."""
        n = max(2, int(gc(a, b) / 10) + 1)
        p = self._xyz(*np.radians(np.array([[a[0]], [a[1]]])))[0]
        q = self._xyz(*np.radians(np.array([[b[0]], [b[1]]])))[0]
        t = np.linspace(0, 1, n)[:, None]
        v = p * (1 - t) + q * t
        v /= np.linalg.norm(v, axis=1)[:, None]
        distance, _ = self.tree.query(v)
        return float(2 * R * np.arcsin(distance.min() / 2))

    def abroad_km(self, track):
        """Kilometres of a route's track (lon, lat points) inside another country; stretches under 5 km are border noise."""
        c = np.array(track)
        where = np.full(len(c), "", dtype=object)
        for code, x0, y0, x1, y1, polygon in self.polygons:
            box = (c[:, 0] >= x0) & (c[:, 0] <= x1) & (c[:, 1] >= y0) & (c[:, 1] <= y1)
            if box.any():
                inside = np.zeros(len(c), bool)
                inside[box] = polygon.contains_points(c[box])
                where[inside] = code
        lat, lon = np.radians(c[:, 1]), np.radians(c[:, 0])
        step = 2 * R * np.arcsin(np.sqrt(np.sin(np.diff(lat) / 2) ** 2 + np.cos(lat[:-1]) * np.cos(lat[1:]) * np.sin(np.diff(lon) / 2) ** 2))
        total = {}
        for i in range(1, len(c)):
            if where[i] and where[i] == where[i - 1]:
                total[where[i]] = total.get(where[i], 0) + float(step[i - 1])
        return {code: km for code, km in total.items() if km >= 5}


def route_in_india(borders, cache, a, b):
    """Road distance from a to b on a route that stays in India, or None if none was found (cached per pair)."""
    return cache.get(f"india:{a[0]:.4f},{a[1]:.4f};{b[0]:.4f},{b[1]:.4f}", lambda: find_route_in_india(borders, a, b))


def find_route_in_india(borders, a, b):
    def route(points):
        url = "https://router.project-osrm.org/route/v1/driving/" + ";".join(f"{lon:.5f},{lat:.5f}" for lat, lon in points) + "?overview=full&geometries=geojson"
        result = osrm(url)["routes"][0]
        return result["distance"] / 1000, borders.abroad_km(result["geometry"]["coordinates"])

    km, abroad = route([a, b])
    if not abroad:
        return km
    best = None
    for name, gateway in sorted(GATEWAYS.items(), key=lambda item: gc(a, item[1]) + gc(item[1], b))[:3]:
        km, abroad = route([a, gateway, b])
        if not abroad and (best is None or km < best):
            best = km
    if best is not None:
        return best
    # Chains of Indian waypoints along the East–West corridor, with the gateways the trip cannot avoid.
    for _, chain in corridor_chains(a, b)[:4]:
        km, abroad = route([a] + [GATEWAYS[name] for name in chain] + [b])
        if not abroad and (best is None or km < best):
            best = km
    return best


CORRIDORS = [["Bareilly", "Gorakhpur", "Muzaffarpur", "Purnia", "Siliguri", "Guwahati", "Jowai"],
             ["Bareilly", "Gorakhpur", "Muzaffarpur", "Purnia", "Siliguri", "Guwahati", "Haflong"],
             ["Malda", "Siliguri", "Guwahati", "Jowai"], ["Malda", "Siliguri", "Guwahati", "Haflong"]]


def corridor_chains(a, b):
    """Runs of corridor waypoints that pass the gateways a trip from a to b needs, shortest first."""
    need = []
    if north_east(a) != north_east(b):
        need += [{"Siliguri"}, {"Guwahati"}]
        far, near = (a, b) if north_east(a) else (b, a)
        if far[0] < 25.3:  # Tripura, Mizoram, the Barak Valley: round Bangladesh through Meghalaya or Dima Hasao
            need.append({"Jowai", "Haflong"})
        if near[1] < 86:  # from west of Bihar: south of Nepal
            need.append({"Purnia", "Malda"})
    elif not north_east(a) and min(a[1], b[1]) < 85 and max(a[1], b[1]) > 87.5:
        need.append({"Purnia", "Malda"})
    chains, seen = [], set()
    for corridor in CORRIDORS:
        for line in (corridor, corridor[::-1]):
            for i in range(len(line)):
                for j in range(i + 2, len(line) + 1):
                    chain = tuple(line[i:j])
                    if chain in seen or not all(set(chain) & names for names in need):
                        continue
                    seen.add(chain)
                    points = [a] + [GATEWAYS[name] for name in chain] + [b]
                    chains.append((sum(gc(p, q) for p, q in zip(points, points[1:])), chain))
    return sorted(chains)


def select(cities, seed, avoid, count=80):
    """Test cities: one per state in turn, random within the state, at least 40 km apart (and 15 km from `avoid`)."""
    rng = random.Random(seed)
    states = sorted({c["s"] for c in cities})
    by_state = {s: [c for c in cities if c["s"] == s] for s in states}
    for s in by_state:
        rng.shuffle(by_state[s])
    chosen = []
    while len(chosen) < count and any(by_state.values()):
        for s in states:
            while by_state[s]:
                c = by_state[s].pop()
                p = (c["la"], c["lo"])
                if all(gc(p, (o["la"], o["lo"])) > 40 for o in chosen) and all(gc(p, (o["la"], o["lo"])) > 15 for o in avoid):
                    chosen.append(c)
                    break
            if len(chosen) >= count:
                break
    return chosen


def main(countries_path, cache_dir, check=True):
    os.makedirs(cache_dir, exist_ok=True)
    cache = Cache(Path(cache_dir) / "osrm.json")
    borders = Borders(countries_path)
    cities = [c for c in json.loads(CITIES.read_text(encoding="utf-8")) if c["s"] not in ("AN", "LD")]

    # 1. Hubs.
    hubs = []
    for c in sorted(cities, key=lambda c: -c["p"]):
        if all(gc((c["la"], c["lo"]), (h["la"], h["lo"])) >= HUB_SPACING_KM for h in hubs):
            hubs.append(c)
    n = len(hubs)
    points = [(h["la"], h["lo"]) for h in hubs]

    # 2. Road distances between hubs (blocks of 45 hubs against 45).
    raw = np.full((n, n), np.nan)
    blocks = [list(range(i, min(n, i + 45))) for i in range(0, n, 45)]
    for bi in range(len(blocks)):
        for bj in range(bi, len(blocks)):
            members = blocks[bi] + ([] if bi == bj else blocks[bj])
            key = "table:" + ";".join(f"{points[k][0]:.4f},{points[k][1]:.4f}" for k in members)
            distances = cache.get(key, lambda: table([points[k] for k in members])["distances"])
            for x, kx in enumerate(members):
                for y, ky in enumerate(members):
                    if distances[x][y] is not None:
                        raw[kx, ky] = distances[x][y] / 1000
    direct = np.where(np.isnan(raw), np.nanmax(raw), raw)
    direct = (direct + direct.T) / 2

    # 3. Kept within India.
    risk = np.zeros((n, n))
    for i in range(n):
        for j in range(i + 1, n):
            risk[i, j] = risk[j, i] = borders.nearest_km(points[i], points[j])
    safe = risk >= BORDER_RISK_KM
    np.fill_diagonal(safe, True)
    legs = np.where(safe, direct, np.inf)
    np.fill_diagonal(legs, 0)
    checked = 0
    for i in range(n):
        for j in range(i + 1, n):
            if not safe[i, j] and gc(points[i], points[j]) <= CHECKED_LEG_KM:
                km = route_in_india(borders, cache, points[i], points[j])
                checked += 1
                if km is not None:
                    legs[i, j] = legs[j, i] = min(legs[i, j], km)
    chained = legs.copy()
    for k in range(n):
        chained = np.minimum(chained, chained[:, k:k + 1] + chained[k:k + 1, :])
    road = np.where(safe, direct, chained)

    # 4. Ratios, stored on a log scale.
    step = math.log(RATIO_MAX / RATIO_MIN) / 255

    def byte(ratio):
        return int(round(math.log(min(RATIO_MAX, max(RATIO_MIN, ratio)) / RATIO_MIN) / step))

    ratio = np.ones((n, n))
    for i in range(n):
        for j in range(n):
            if i != j:
                ratio[i, j] = road[i, j] / land_path(points[i], points[j])
    local = []
    for i in range(n):
        nearest = sorted(range(n), key=lambda j: land_path(points[i], points[j]))[1:7]
        local.append(float(np.median([ratio[i, j] for j in nearest])))
    pair_bytes = bytes(byte(ratio[i, j]) for i in range(n) for j in range(i + 1, n))
    import base64
    OUT.write_text(
        "// Generated by scripts/build-road-data.py. Road distances between TEMT's road hubs, measured on OpenStreetMap's\n"
        "// road network with OSRM and kept within India, stored as the ratio of road to straight-line distance.\n"
        "// Road data © OpenStreetMap contributors, available under the Open Database Licence (ODbL).\n"
        f"export const ROAD_RATIO_MIN = {RATIO_MIN};\n"
        f"export const ROAD_RATIO_LOG_STEP = Math.log({RATIO_MAX} / {RATIO_MIN}) / 255;\n"
        "/** Hubs: name, state, latitude, longitude. */\n"
        f"export const ROAD_HUBS: readonly (readonly [string, string, number, number])[] = {json.dumps([[h['n'], h['s'], h['la'], h['lo']] for h in hubs], ensure_ascii=False, separators=(',', ':'))};\n"
        "/** One byte per hub pair (i < j, row by row): ratio = ROAD_RATIO_MIN × e^(byte × ROAD_RATIO_LOG_STEP). */\n"
        f'export const ROAD_RATIOS = "{base64.b64encode(pair_bytes).decode()}";\n'
        "/** One byte per hub: its typical ratio to the nearby hubs, for trips whose ends share hubs. */\n"
        f'export const ROAD_LOCAL = "{base64.b64encode(bytes(byte(x) for x in local)).decode()}";\n',
        encoding="utf-8",
    )
    print(f"{n} hubs; {int((~safe).sum() // 2)} hub pairs near a border, built from {checked} border legs routed with their full track.")

    if not check:
        return

    # The check.
    decoded = lambda b: RATIO_MIN * math.exp(b * step)
    index = {}
    at = 0
    for i in range(n):
        for j in range(i + 1, n):
            index[(i, j)] = decoded(pair_bytes[at])
            at += 1
    local_q = [decoded(byte(x)) for x in local]

    def temt(a, b):
        path = land_path(a, b)
        near_a = sorted((gc(a, p), k) for k, p in enumerate(points))[:3]
        near_b = sorted((gc(b, p), k) for k, p in enumerate(points))[:3]
        if near_a[0][0] > 150 or near_b[0][0] > 150:
            return path * 1.22
        weighted = total = 0.0
        for da, i in near_a:
            for db, j in near_b:
                weight = 1 / ((da + 5) * (db + 5)) ** 1.5
                weighted += weight * (local_q[i] if i == j else index[(min(i, j), max(i, j))])
                total += weight
        return path * weighted / total

    first = select(cities, 11, [])
    second = select(cities, 22, first)
    groups = {"A": first, "B": second}
    # Pairs near a border: 30 per group at random, routed within India (the group's other pairs near a border are left out).
    rng = random.Random(5)
    sampled, at_risk = {}, {}
    for label in ("B", "A"):
        pts = [(c["la"], c["lo"]) for c in groups[label]]
        pairs = [(i, j) for i in range(len(pts)) for j in range(i + 1, len(pts)) if borders.nearest_km(pts[i], pts[j]) < BORDER_RISK_KM]
        at_risk[label] = set(pairs)
        rng.shuffle(pairs)
        sampled[label] = pairs[:30]
    report = {}
    for label in ("A", "B"):
        pts = [(c["la"], c["lo"]) for c in groups[label]]
        key = "table:" + ";".join(f"{p[0]:.4f},{p[1]:.4f}" for p in pts)
        distances = cache.get(key, lambda: table(pts)["distances"])
        errors, old_errors, border_errors = [], [], []
        for i in range(len(pts)):
            for j in range(len(pts)):
                if i != j and (min(i, j), max(i, j)) not in at_risk[label] and distances[i][j] is not None:
                    actual = distances[i][j] / 1000
                    errors.append((temt(pts[i], pts[j]) / actual - 1) * 100)
                    old_errors.append((land_path(pts[i], pts[j]) * 1.22 / actual - 1) * 100)
        for i, j in sampled[label]:
            actual = route_in_india(borders, cache, pts[i], pts[j])
            if actual is not None:
                border_errors += [(temt(pts[i], pts[j]) / actual - 1) * 100, (temt(pts[j], pts[i]) / actual - 1) * 100]
        report[label] = {"away from borders": summary(errors), "near a border": summary(border_errors), "previous model, away from borders": summary(old_errors)}
        for name, values in report[label].items():
            print(f"Test cities {label}, {name}: " + ", ".join(f"{k} {v}" for k, v in values.items()))
    (Path(cache_dir) / "road-check.json").write_text(json.dumps(report, indent=1))


def summary(errors):
    if not errors:
        return {}
    absolute = sorted(abs(e) for e in errors)
    pick = lambda q: round(absolute[min(len(absolute) - 1, int(q * len(absolute)))], 1)
    return {"pairs": len(errors), "median %": pick(0.5), "mean %": round(sum(absolute) / len(absolute), 1), "90th percentile %": pick(0.9),
            "within 5%": f"{sum(e <= 5 for e in absolute) / len(absolute):.0%}", "within 10%": f"{sum(e <= 10 for e in absolute) / len(absolute):.0%}",
            "bias %": round(sum(errors) / len(errors), 1), "worst %": round(absolute[-1], 1)}


if __name__ == "__main__":
    args = [arg for arg in sys.argv[1:] if arg != "--no-check"]
    if len(args) not in (1, 2):
        raise SystemExit(__doc__)
    main(args[0], args[1] if len(args) == 2 else str(ROOT / ".cache" / "road"), check="--no-check" not in sys.argv)
