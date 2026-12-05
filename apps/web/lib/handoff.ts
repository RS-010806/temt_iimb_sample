import type { Place } from "./places";

/**
 * Origin, destination and cargo carried between Calculate, Compare modes and the transport chain within a visit, so
 * places such as railway stations (Ahmedabad Jn → Panipat Jn) arrive exactly as chosen instead of being searched again.
 */
export interface RouteHandoff { from?: Place; to?: Place; tonnes?: number; mode?: string }

const KEY = "temt-route-handoff";

export function saveHandoff(value: RouteHandoff) {
  try { sessionStorage.setItem(KEY, JSON.stringify({ ...value, at: Date.now() })); } catch { /* storage unavailable */ }
}

export function readHandoff(): RouteHandoff | undefined {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return undefined;
    const value = JSON.parse(raw) as RouteHandoff & { at?: number };
    // Only within the same visit to the tools, not days later.
    return value.at && Date.now() - value.at < 6 * 60 * 60 * 1000 ? value : undefined;
  } catch { return undefined; }
}
