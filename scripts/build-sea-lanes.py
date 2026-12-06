#!/usr/bin/env python3
"""
Checks TEMT's sea routes against a land map so that every leg of a voyage is open water.

  python3 -I scripts/build-sea-lanes.py <ne_50m_land.geojson>

Land comes from Natural Earth's 1:50m land polygons (public domain), at about 5 km resolution. The shallow
Palk Strait and Adam's Bridge between India and Sri Lanka are treated as land: merchant ships sail round Sri Lanka.

1. TEMT's curated network (Indian ports and the main international ports, packages/calculator/src/v2/geo.ts):
   every pair of offshore waypoints and ports whose straight line stays at sea is joined. A voyage then takes the
   shortest open-water line, as a ship's track does, instead of hopping from one coastal waypoint to the next.
   Written to packages/calculator/src/v2/sea-lanes.ts.
2. The global sea-lane network (apps/web/public/data/sea/network.json): around the Indian subcontinent, straight legs
   that cross land (such as a leg through the Palk Strait) are removed. Elsewhere the map's 5 km cells would also
   catch genuine narrow channels, so other legs are kept.
3. Every port's way onto the global network: the nearest lane points it reaches in a straight line over water
   (the nearest point by distance alone can lie across a peninsula). Written into ports.json and network.json.
"""
import json
import math
import re
import sys
from pathlib import Path

import numpy as np
from matplotlib.path import Path as Polygon

ROOT = Path(__file__).resolve().parent.parent
GEO_TS = ROOT / "packages/calculator/src/v2/geo.ts"
LANES_TS = ROOT / "packages/calculator/src/v2/sea-lanes.ts"
SEA = ROOT / "apps/web/public/data/sea"
R = 6371.0088
CELL = 0.04  # degrees, about 4.4 km
SHALLOWS = [(8.9, 10.45, 78.9, 80.35)]  # Palk Strait and Adam's Bridge: (lat min, lat max, lon min, lon max)
SOUTH_ASIA = (0.0, 30.0, 65.0, 100.0)  # where legs over land are removed (lat min, lat max, lon min, lon max)
CANALS = [(29.8, 31.4, 32.15, 32.75), (8.8, 9.5, -80.0, -79.4), (53.8, 54.5, 8.9, 10.3), (37.85, 38.0, 22.85, 23.1)]
PORT_CLEARANCE_KM = 12  # a port sits on the shore: its first kilometres of approach are harbour, not open sea
NODE_CLEARANCE_KM = 3


def land_mask(geojson_path):
    rows, cols = int(180 / CELL), int(360 / CELL)
    mask = np.zeros((rows, cols), dtype=bool)
    data = json.loads(Path(geojson_path).read_text(encoding="utf-8"))
    for feature in data["features"]:
        geometry = feature["geometry"]
        polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
        for polygon in polygons:
            ring = np.array(polygon[0])
            lon0, lat0 = ring.min(axis=0)
            lon1, lat1 = ring.max(axis=0)
            c0, c1 = int((lon0 + 180) / CELL), min(cols - 1, int((lon1 + 180) / CELL))
            r0, r1 = int((lat0 + 90) / CELL), min(rows - 1, int((lat1 + 90) / CELL))
            lons = -180 + (np.arange(c0, c1 + 1) + 0.5) * CELL
            lats = -90 + (np.arange(r0, r1 + 1) + 0.5) * CELL
            grid_lon, grid_lat = np.meshgrid(lons, lats)
            inside = Polygon(ring).contains_points(np.column_stack([grid_lon.ravel(), grid_lat.ravel()])).reshape(grid_lat.shape)
            for hole in polygon[1:]:
                inside &= ~Polygon(np.array(hole)).contains_points(np.column_stack([grid_lon.ravel(), grid_lat.ravel()])).reshape(grid_lat.shape)
            mask[r0:r1 + 1, c0:c1 + 1] |= inside
    for lat0, lat1, lon0, lon1 in SHALLOWS:
        mask[int((lat0 + 90) / CELL):int((lat1 + 90) / CELL) + 1, int((lon0 + 180) / CELL):int((lon1 + 180) / CELL) + 1] = True
    return mask


def great_circle_km(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * R * math.asin(min(1.0, math.sqrt(h)))


def samples(a, b, step_km=3.0):
    """Points along the great circle from a to b (lat, lon), with their distance from a in km."""
    total = great_circle_km(a, b)
    n = max(2, int(total / step_km) + 1)
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    p = np.array([math.cos(lat1) * math.cos(lon1), math.cos(lat1) * math.sin(lon1), math.sin(lat1)])
    q = np.array([math.cos(lat2) * math.cos(lon2), math.cos(lat2) * math.sin(lon2), math.sin(lat2)])
    omega = math.acos(max(-1.0, min(1.0, float(p @ q))))
    t = np.linspace(0, 1, n)
    if omega < 1e-9:
        v = np.outer(1 - t, p) + np.outer(t, q)
    else:
        v = (np.outer(np.sin((1 - t) * omega), p) + np.outer(np.sin(t * omega), q)) / math.sin(omega)
    lats = np.degrees(np.arcsin(np.clip(v[:, 2], -1, 1)))
    lons = np.degrees(np.arctan2(v[:, 1], v[:, 0]))
    return lats, lons, t * total


def land_km(mask, a, b, clear_a=0.0, clear_b=0.0, canals=False):
    """Kilometres of the straight line from a to b that lie on land, outside the clearances at each end."""
    lats, lons, along = samples(a, b)
    rows = np.clip(((lats + 90) / CELL).astype(int), 0, mask.shape[0] - 1)
    cols = ((lons + 180) / CELL).astype(int) % mask.shape[1]
    on_land = mask[rows, cols] & (along > clear_a) & (along < along[-1] - clear_b)
    if canals:
        for lat0, lat1, lon0, lon1 in CANALS:
            on_land &= ~((lats >= lat0) & (lats <= lat1) & (lons >= lon0) & (lons <= lon1))
    step = along[1] - along[0] if len(along) > 1 else 0
    return float(on_land.sum() * step)


def curated_points():
    source = GEO_TS.read_text(encoding="utf-8")
    nodes_block = source[source.index("const NODES"):source.index("const EDGES")]
    nodes = {name: (float(lat), float(lon)) for name, lat, lon in re.findall(r"([A-Z_]+): \{ lat: (-?[\d.]+), lon: (-?[\d.]+) \}", nodes_block)}
    ports = {pid: (float(lat), float(lon)) for pid, lat, lon in re.findall(r'P\("([a-z-]+)", "[^"]*", "[A-Z]{2}", (-?[\d.]+), (-?[\d.]+),', source)}
    return nodes, ports


def main(land_path):
    mask = land_mask(land_path)
    nodes, ports = curated_points()

    # 1. Curated network: open-water lines between waypoints, and from each port to the waypoints and ports it sees.
    points = {**{k: (v, NODE_CLEARANCE_KM) for k, v in nodes.items()}, **{k: (v, PORT_CLEARANCE_KM) for k, v in ports.items()}}
    names = sorted(points)
    lanes = []
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            (pa, ca), (pb, cb) = points[a], points[b]
            if great_circle_km(pa, pb) < 2 * max(ca, cb):
                continue
            if land_km(mask, pa, pb, ca, cb) == 0:
                lanes.append((a, b))
    LANES_TS.write_text(
        "// Generated by scripts/build-sea-lanes.py: pairs of curated sea points (offshore waypoints and ports) joined by a\n"
        "// straight line over open water, checked against Natural Earth 1:50m land with the Palk Strait closed.\n"
        f"export const OPEN_WATER: readonly (readonly [string, string])[] = {json.dumps(lanes, separators=(',', ':'))};\n",
        encoding="utf-8",
    )

    # 2. Global network: drop straight legs across land, other than canals.
    network = json.loads((SEA / "network.json").read_text(encoding="utf-8"))
    coords = [(network["nodes"][2 * i + 1], network["nodes"][2 * i]) for i in range(len(network["nodes"]) // 2)]
    kept, removed = [], []
    flat = network["edges"]
    for i in range(0, len(flat), 3):
        a, b, km = flat[i], flat[i + 1], flat[i + 2]
        chord = great_circle_km(coords[a], coords[b])
        in_region = all(SOUTH_ASIA[0] <= c[0] <= SOUTH_ASIA[1] and SOUTH_ASIA[2] <= c[1] <= SOUTH_ASIA[3] for c in (coords[a], coords[b]))
        if in_region and km <= chord * 1.02 + 1 and land_km(mask, coords[a], coords[b], NODE_CLEARANCE_KM, NODE_CLEARANCE_KM, canals=True) > 15:
            removed.append((coords[a], coords[b], km))
            continue
        kept += [a, b, km]
    network["edges"] = kept

    # 3. Ways onto the global network: the nearest lane points each port reaches over water.
    lat = np.radians(np.array([c[0] for c in coords]))
    lon = np.radians(np.array([c[1] for c in coords]))

    def entries(point, clearance):
        plat, plon = math.radians(point[0]), math.radians(point[1])
        d = 2 * R * np.arcsin(np.sqrt(np.sin((lat - plat) / 2) ** 2 + math.cos(plat) * np.cos(lat) * np.sin((lon - plon) / 2) ** 2))
        found = []
        for node in np.argsort(d)[:40]:
            if d[node] > 1500:
                break
            if land_km(mask, point, coords[node], clearance, NODE_CLEARANCE_KM) == 0:
                found.append([int(node), round(float(d[node]), 1)])
                if len(found) == 3:
                    break
        return found

    port_file = json.loads((SEA / "ports.json").read_text(encoding="utf-8"))
    unreachable = 0
    for row in port_file["ports"]:
        found = entries((row[4], row[5]), PORT_CLEARANCE_KM)
        unreachable += not found
        del row[6:]
        row.append(found)
    network["entries"] = {pid: entries(p, PORT_CLEARANCE_KM) for pid, p in sorted(ports.items())}
    network["landCheck"] = "Natural Earth 1:50m land (public domain); legs over land removed, other than canals"
    (SEA / "network.json").write_text(json.dumps(network, separators=(",", ":")), encoding="utf-8")
    (SEA / "ports.json").write_text(json.dumps(port_file, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    print(f"Curated network: {len(names)} points, {len(lanes)} open-water lines.")
    print(f"Global network: removed {len(removed)} legs that cross land around India:")
    for a, b, km in removed:
        print(f"  ({a[0]:.2f}, {a[1]:.2f}) to ({b[0]:.2f}, {b[1]:.2f}), {km:,.0f} km")
    print(f"Ports with no straight line to the network over water (they keep the nearest point): {unreachable}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
