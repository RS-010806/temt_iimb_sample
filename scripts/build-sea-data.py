#!/usr/bin/env python3
"""
Builds TEMT's worldwide sea data for international voyages (for example Houston to Chennai):

  apps/web/public/data/sea/network.json  the global sea-lane network, as nodes and edges with lengths in km
  apps/web/public/data/sea/ports.json    about 1,600 seaports outside India, keyed by UN/LOCODE

Sources (both read as data only):
  - Sea lanes: Eurostat searoute "marnet_plus_100km" (EUPL-1.2), built from Oak Ridge National Laboratory's Global
    Shipping Lane Network and enriched with AIS data; it includes the Suez and Panama canals and the main straits.
    As redistributed in the searoute-ts package (dist/data/marnet.cjs).
  - Ports: marchah/sea-ports (MIT), derived from UN/LOCODE. As redistributed in searoute-ts (dist/ports.json).

Indian ports keep TEMT's own curated list in packages/calculator/src/v2/geo.ts.

  python3 -I scripts/build-sea-data.py <marnet.cjs> <ports.json>
"""
import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "apps/web/public/data/sea"


def haversine_km(a, b):
    lon1, lat1 = map(math.radians, a)
    lon2, lat2 = map(math.radians, b)
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371.0088 * math.asin(min(1, math.sqrt(h)))


def read_network(path):
    text = Path(path).read_text(encoding="utf-8")
    match = re.search(r"JSON\.parse\(\s*'(.*)'\s*,?\s*\)", text, re.S)
    if not match:
        raise SystemExit("Could not find the network JSON in " + path)
    # The JSON sits in a JavaScript single-quoted string: undo its escapes.
    raw = match.group(1).replace("\\'", "'").replace("\\\\", "\\")
    return json.loads(raw)


def main(network_path, ports_path):
    collection = read_network(network_path)
    nodes, index, edges = [], {}, {}

    def node(coord):
        lon, lat = coord[0], coord[1]
        if lon <= -180:
            lon = 180.0  # the two sides of the antimeridian are one place
        key = (round(lon, 4), round(lat, 4))
        if key not in index:
            index[key] = len(nodes)
            nodes.append(key)
        return index[key]

    for feature in collection["features"]:
        geometry = feature.get("geometry") or {}
        lines = [geometry["coordinates"]] if geometry.get("type") == "LineString" else geometry.get("coordinates", []) if geometry.get("type") == "MultiLineString" else []
        for line in lines:
            if len(line) < 2:
                continue
            km = sum(haversine_km(line[i], line[i + 1]) for i in range(len(line) - 1))
            a, b = node(line[0]), node(line[-1])
            if a == b:
                continue
            key = (min(a, b), max(a, b))
            if key not in edges or km < edges[key]:
                edges[key] = km

    flat_nodes = [value for lon, lat in nodes for value in (lon, lat)]
    flat_edges = [value for (a, b), km in sorted(edges.items()) for value in (a, b, round(km, 1))]
    OUT.mkdir(parents=True, exist_ok=True)
    network = {
        "source": "Eurostat searoute marnet_plus_100km (EUPL-1.2), from Oak Ridge National Laboratory's Global Shipping Lane Network",
        "nodes": flat_nodes,
        "edges": flat_edges,
    }
    (OUT / "network.json").write_text(json.dumps(network, separators=(",", ":")), encoding="utf-8")

    ports = json.loads(Path(ports_path).read_text(encoding="utf-8"))
    rows = []
    for code, port in sorted(ports.items()):
        if not re.fullmatch(r"[A-Z]{5}", code) or code.startswith("IN"):
            continue
        lon, lat = port["coordinates"][:2]
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        rows.append([code, port["name"].strip(), code[:2], port.get("country", "").strip(), round(lat, 4), round(lon, 4)])
    (OUT / "ports.json").write_text(json.dumps({"source": "marchah/sea-ports (MIT), from UN/LOCODE", "ports": rows}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Sea network: {len(nodes)} nodes, {len(edges)} edges. Ports outside India: {len(rows)}.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2])
