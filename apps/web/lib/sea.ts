import { KM_PER_NAUTICAL_MILE, PORTS, greatCircleKm, seaApproach, seaRoute, seaRoutePoints, type LatLon } from "@temt/calculator";

/**
 * Worldwide ports and sea routes, for voyages beyond TEMT's curated Indian coastal network (for example Houston to
 * Chennai). The data loads only when a sea voyage needs it:
 *
 * - /data/sea/ports.json: 1,568 seaports outside India, keyed by UN/LOCODE (marchah/sea-ports, from UN/LOCODE);
 * - /data/sea/network.json: the global sea-lane network, Eurostat searoute marnet_plus_100km (built from Oak Ridge
 *   National Laboratory's Global Shipping Lane Network), which includes the Suez and Panama canals and main straits.
 *
 * Indian ports and TEMT's listed international ports keep the curated network in the calculator; a voyage to or from
 * any other port uses the global network, joined to Indian ports at their own offshore approach points.
 */

export interface WorldPort extends LatLon { code: string; name: string; country: string; countryName: string; entries?: [node: number, km: number][] }
type PortRow = [code: string, name: string, country: string, countryName: string, lat: number, lon: number, entries?: [number, number][]];

interface SeaNetwork { points: LatLon[]; offsets: Int32Array; targets: Int32Array; km: Float32Array; entries: Record<string, [number, number][]> }

const cache: { ports?: Promise<WorldPort[]>; network?: Promise<SeaNetwork> } = {};

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Sea data unavailable (${response.status})`);
  return response.json() as Promise<T>;
}

export const loadWorldPorts = () => (cache.ports ??= getJson<{ ports: PortRow[] }>("/data/sea/ports.json")
  .then(({ ports }) => ports.map(([code, name, country, countryName, lat, lon, entries]) => ({ code, name, country, countryName, lat, lon, entries: entries?.length ? entries : undefined })))
  .catch((error) => { cache.ports = undefined; throw error; }));

export const loadSeaNetwork = () => (cache.network ??= getJson<{ nodes: number[]; edges: number[]; entries?: Record<string, [number, number][]> }>("/data/sea/network.json").then(({ nodes, edges, entries }) => {
  const count = nodes.length / 2;
  const points = Array.from({ length: count }, (_, i) => ({ lon: nodes[2 * i]!, lat: nodes[2 * i + 1]! }));
  const degree = new Int32Array(count + 1);
  for (let i = 0; i < edges.length; i += 3) { degree[edges[i]! + 1]! += 1; degree[edges[i + 1]! + 1]! += 1; }
  for (let i = 1; i <= count; i++) degree[i]! += degree[i - 1]!;
  const offsets = degree.slice();
  const fill = degree.slice(0, count);
  const targets = new Int32Array(edges.length / 3 * 2);
  const km = new Float32Array(edges.length / 3 * 2);
  for (let i = 0; i < edges.length; i += 3) {
    const a = edges[i]!, b = edges[i + 1]!, length = edges[i + 2]!;
    targets[fill[a]!] = b; km[fill[a]!] = length; fill[a]! += 1;
    targets[fill[b]!] = a; km[fill[b]!] = length; fill[b]! += 1;
  }
  return { points, offsets, targets, km, entries: entries ?? {} };
}).catch((error) => { cache.network = undefined; throw error; }));

/** Whether a port is on TEMT's curated network (Indian ports and the main international hubs). */
export const isCuratedPort = (code?: string) => !!code && PORTS.some((port) => port.id === code);

function nearestNode(network: SeaNetwork, point: LatLon) {
  let best = 0, bestKm = Infinity;
  for (let i = 0; i < network.points.length; i++) {
    const km = greatCircleKm(point, network.points[i]!);
    if (km < bestKm) { bestKm = km; best = i; }
  }
  return { node: best, km: bestKm };
}

/** Dijkstra over the global network from several starting nodes (each with a cost) to several end nodes. */
function shortest(network: SeaNetwork, starts: { node: number; cost: number }[], ends: Map<number, number>) {
  const count = network.points.length;
  const dist = new Float64Array(count).fill(Infinity);
  const prev = new Int32Array(count).fill(-1);
  const heap: [number, number][] = [];
  const push = (item: [number, number]) => {
    heap.push(item);
    for (let i = heap.length - 1; i > 0;) { const parent = (i - 1) >> 1; if (heap[parent]![0] <= heap[i]![0]) break; [heap[parent], heap[i]] = [heap[i]!, heap[parent]!]; i = parent; }
  };
  const pop = () => {
    const top = heap[0]!, last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!]; i = m;
      }
    }
    return top;
  };
  for (const { node, cost } of starts) if (cost < dist[node]!) { dist[node] = cost; push([cost, node]); }
  let best = Infinity, bestEnd = -1;
  while (heap.length) {
    const [d, u] = pop();
    if (d > dist[u]! || d >= best) continue;
    const exit = ends.get(u);
    if (exit !== undefined && d + exit < best) { best = d + exit; bestEnd = u; }
    for (let e = network.offsets[u]!; e < network.offsets[u + 1]!; e++) {
      const v = network.targets[e]!, next = d + network.km[e]!;
      if (next < dist[v]!) { dist[v] = next; prev[v] = u; push([next, v]); }
    }
  }
  if (bestEnd < 0) return undefined;
  const path: LatLon[] = [];
  for (let node = bestEnd; node >= 0; node = prev[node]!) path.unshift(network.points[node]!);
  return { km: best, path };
}

export interface SeaVoyage { km: number; nauticalMiles: number; path: LatLon[]; network: "curated" | "global" }

/**
 * Shortest sea route between two ports. Ports on TEMT's curated network use it; any other port uses the global
 * sea-lane network, entering it at the nearest lane (curated ports enter at their own offshore approach points).
 */
export async function seaVoyage(from: { code?: string } & LatLon, to: { code?: string } & LatLon): Promise<SeaVoyage | undefined> {
  if (isCuratedPort(from.code) && isCuratedPort(to.code)) {
    const route = seaRoute(from.code!, to.code!);
    if (route) return { km: route.km, nauticalMiles: route.nauticalMiles, path: seaRoutePoints(from.code!, to.code!, route.via), network: "curated" };
  }
  const network = await loadSeaNetwork();
  const ports = await loadWorldPorts();
  const entries = (place: { code?: string } & LatLon) => {
    // The lane points a port reaches in a straight line over water, found when the data was built (scripts/build-sea-lanes.py).
    const known = place.code ? network.entries[place.code] ?? ports.find((port) => port.code === place.code)?.entries : undefined;
    if (known?.length) return known.map(([node, km]) => ({ node, cost: km, via: network.points[node]! }));
    const approach = isCuratedPort(place.code) ? seaApproach(place.code!) : [];
    const points = approach.length ? approach : [{ point: { lat: place.lat, lon: place.lon }, km: 0 }];
    return points.map(({ point, km }) => { const snap = nearestNode(network, point); return { node: snap.node, cost: km + snap.km, via: point }; });
  };
  const starts = entries(from), ends = entries(to);
  const exits = new Map<number, number>();
  for (const end of ends) exits.set(end.node, Math.min(exits.get(end.node) ?? Infinity, end.cost));
  const found = shortest(network, starts, exits);
  if (!found) return undefined;
  const path = [{ lat: from.lat, lon: from.lon }, ...found.path, { lat: to.lat, lon: to.lon }];
  return { km: found.km, nauticalMiles: found.km / KM_PER_NAUTICAL_MILE, path, network: "global" };
}
