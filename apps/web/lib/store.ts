"use client";

import { useSyncExternalStore } from "react";
import type { FactorSetId } from "@temt/calculator";
import { compute, type ComputedShipment, type ShipmentRecord } from "./records";
import { uid } from "./format";

export interface Settings {
  organisation: { name: string; symbol?: string; industry?: string; revenueCrore?: number; contact?: string };
  factorSet: FactorSetId;
  /** 2 = TEMT's own factor set became the default (earlier workspaces defaulted to GLEC). */
  factorSetVersion?: number;
  businessUnits: string[];
  target: { baseYear: string; targetYear: string; reductionPercent: number };
  carbonPriceInrPerTonne: number;
  units: "auto" | "t" | "kg";
  onboarded: boolean;
  copilot: { engine: "builtin" | "local-llm"; endpoint: string; model: string };
}

export interface ActivityEntry {
  id: string;
  at: string;
  action: string;
  detail: string;
}

export interface State {
  hydrated: boolean;
  storage: "indexeddb" | "localstorage" | "memory";
  /**
   * "guest": someone trying TEMT without an account. Their workspace lives in memory only: nothing is written to
   * the browser, and it is gone when the tab closes or reloads (it moves into their account if they sign up).
   * "account": a signed-in user's workspace, kept in this browser for speed and offline use and synced to the
   * account in the cloud database.
   */
  keeping: "guest" | "account";
  /** The signed-in user whose workspace this is. */
  owner?: string;
  shipments: ShipmentRecord[];
  settings: Settings;
  activity: ActivityEntry[];
}

export const DEFAULT_SETTINGS: Settings = {
  organisation: { name: "" },
  factorSet: "temt",
  factorSetVersion: 3,
  businessUnits: ["Operations"],
  target: { baseYear: "FY 2024–25", targetYear: "FY 2030–31", reductionPercent: 30 },
  carbonPriceInrPerTonne: 0,
  units: "auto",
  onboarded: false,
  copilot: { engine: "builtin", endpoint: "http://localhost:11434/v1", model: "qwen2.5:3b" },
};

const INITIAL: State = { hydrated: false, storage: "memory", keeping: "guest", shipments: [], settings: DEFAULT_SETTINGS, activity: [] };
let state: State = INITIAL;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Fill missing settings and move older workspaces to the current factor-set ids and default. */
export function normaliseSettings(saved?: Partial<Settings>): Settings {
  const merged: Settings = { ...DEFAULT_SETTINGS, ...saved, organisation: { ...DEFAULT_SETTINGS.organisation, ...saved?.organisation }, target: { ...DEFAULT_SETTINGS.target, ...saved?.target }, copilot: { ...DEFAULT_SETTINGS.copilot, ...saved?.copilot } };
  // TEMT has one factor set: workspaces that chose an earlier option move onto it.
  merged.factorSet = "temt";
  merged.factorSetVersion = 3;
  return merged;
}

export function getState() {
  return state;
}

export function useStore<T>(selector: (state: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(INITIAL));
}

// ─── Persistence: IndexedDB with a localStorage fallback ───────────────────

const DB_NAME = "temt-workspace";
const STORE = "kv";
const LS_PREFIX = "temt:";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function lsGet<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

function lsSet(key: string, value: unknown) {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
  } catch {
    // Quota exceeded or storage blocked; the in-memory workspace still works for this session.
  }
}

function lsRemove(key: string) {
  try { localStorage.removeItem(LS_PREFIX + key); } catch { /* storage blocked */ }
}

/** This browser's copy of a workspace: a signed-in user's (keys prefixed with their id) or, from before accounts were
 * required, an unowned one, which moves into the first account that signs in here. */
const keyOf = (owner: string | undefined, name: string) => (owner ? `u:${owner}:${name}` : name);
/** The user signed in on this browser, so their workspace opens straight away while the session is checked. */
const SIGNED_IN_KEY = "account";

interface Cached { storage: State["storage"]; shipments?: ShipmentRecord[]; settings?: Partial<Settings>; activity?: ActivityEntry[]; journal: boolean }

async function readCache(owner: string | undefined): Promise<Cached> {
  let storage: State["storage"] = "indexeddb";
  let shipments: ShipmentRecord[] | undefined;
  let settings: Partial<Settings> | undefined;
  let activity: ActivityEntry[] | undefined;
  try {
    [shipments, settings, activity] = await Promise.all([idbGet<ShipmentRecord[]>(keyOf(owner, "shipments")), idbGet<Settings>(keyOf(owner, "settings")), idbGet<ActivityEntry[]>(keyOf(owner, "activity"))]);
  } catch {
    storage = "localstorage";
    shipments = lsGet(keyOf(owner, "shipments"));
    settings = lsGet(keyOf(owner, "settings"));
    activity = lsGet(keyOf(owner, "activity"));
  }
  // A journal means the last session closed before its final save finished: it holds the newest state.
  const journal = lsGet<{ shipments: ShipmentRecord[]; settings: Settings; activity: ActivityEntry[] }>(keyOf(owner, "journal"));
  if (journal && Array.isArray(journal.shipments)) return { storage, ...journal, journal: true };
  return { storage, shipments, settings, activity, journal: false };
}

async function clearCache(owner: string | undefined) {
  for (const name of ["shipments", "settings", "activity"]) {
    try { await idbDelete(keyOf(owner, name)); } catch { /* IndexedDB unavailable */ }
    lsRemove(keyOf(owner, name));
  }
  lsRemove(keyOf(owner, "journal"));
}

const guestState = (storage: State["storage"]): State => ({ hydrated: true, storage, keeping: "guest", owner: undefined, shipments: [], settings: normaliseSettings(), activity: [] });

let hydrating: Promise<void> | undefined;
export function hydrate() {
  if (typeof window === "undefined") return Promise.resolve();
  hydrating ??= (async () => {
    const owner = lsGet<string>(SIGNED_IN_KEY);
    if (!owner) {
      // A guest: an empty, unsaved workspace. Nothing earlier in this browser is shown until someone signs in.
      state = guestState(typeof indexedDB === "undefined" ? "localstorage" : "indexeddb");
      emit();
      return;
    }
    const cache = await readCache(owner);
    state = {
      hydrated: true,
      storage: cache.storage,
      keeping: "account",
      owner,
      shipments: Array.isArray(cache.shipments) ? cache.shipments : [],
      settings: normaliseSettings(cache.settings),
      activity: Array.isArray(cache.activity) ? cache.activity : [],
    };
    emit();
    if (cache.journal) void save();
  })();
  return hydrating;
}

/**
 * Open a signed-in user's workspace: their copy in this browser or, the first time, a copy saved here before accounts
 * were required. Shipments made as a guest during this visit are kept aside under the account (see `takeGuestWork`)
 * and added once the account copy is in sync, so a reload while signing in does not lose them.
 */
export async function openAccountWorkspace(userId: string) {
  await hydrate();
  if (state.keeping === "account" && state.owner === userId) return;
  const guestWork = state.keeping === "guest" ? state.shipments.filter((row) => row.source !== "sample") : [];
  if (guestWork.length) lsSet(keyOf(userId, "guest-work"), [...(lsGet<ShipmentRecord[]>(keyOf(userId, "guest-work")) ?? []), ...guestWork]);
  if (state.keeping === "account") await flushSave();
  let cache = await readCache(userId);
  let adopted = false;
  if (!cache.shipments?.length && !cache.settings) {
    const unowned = await readCache(undefined);
    if (unowned.shipments?.length || unowned.settings) { cache = unowned; adopted = true; }
  }
  lsSet(SIGNED_IN_KEY, userId);
  state = {
    hydrated: true,
    storage: cache.storage,
    keeping: "account",
    owner: userId,
    shipments: Array.isArray(cache.shipments) ? cache.shipments : [],
    settings: normaliseSettings(cache.settings),
    activity: Array.isArray(cache.activity) ? cache.activity : [],
  };
  emit();
  await save();
  if (adopted) await clearCache(undefined);
}

/** The shipments a guest made before signing in to this account, handed over once; they stay kept until then. */
export function takeGuestWork(userId: string): { rows: ShipmentRecord[]; done: () => void } {
  const key = keyOf(userId, "guest-work");
  return { rows: lsGet<ShipmentRecord[]>(key) ?? [], done: () => lsRemove(key) };
}

/**
 * Close the signed-in workspace (sign-out, an expired session or a deleted account) and continue as a guest.
 * `forget` removes the account's copy from this browser; keep it when changes have not reached the account yet.
 */
export async function closeAccountWorkspace({ forget }: { forget: boolean }) {
  await hydrate();
  if (state.keeping !== "account") return;
  const owner = state.owner;
  await flushSave();
  lsRemove(SIGNED_IN_KEY);
  if (forget) await clearCache(owner);
  state = guestState(state.storage);
  emit();
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pendingSave = false;
let flushRegistered = false;
function persist() {
  // Guests' work is never written to the browser.
  if (typeof window === "undefined" || !state.hydrated || state.keeping !== "account") return;
  clearTimeout(saveTimer);
  pendingSave = true;
  // Save straight away if the tab is hidden, reloaded or closed before the short batching delay ends.
  if (!flushRegistered) {
    flushRegistered = true;
    const flush = () => {
      if (!pendingSave) return;
      clearTimeout(saveTimer);
      if (state.keeping !== "account") return;
      // IndexedDB writes can be cut off while a page unloads; a synchronous journal survives and is replayed on load.
      lsSet(keyOf(state.owner, "journal"), { shipments: state.shipments, settings: state.settings, activity: state.activity });
      void save();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
  }
  saveTimer = setTimeout(() => void save(), 250);
}

async function save() {
  pendingSave = false;
  const snapshot = state;
  if (snapshot.keeping !== "account" || !snapshot.owner) return;
  const key = (name: string) => keyOf(snapshot.owner, name);
  if (snapshot.storage === "indexeddb") {
    try {
      await Promise.all([idbSet(key("shipments"), snapshot.shipments), idbSet(key("settings"), snapshot.settings), idbSet(key("activity"), snapshot.activity)]);
      if (!pendingSave) lsRemove(key("journal"));
      return;
    } catch {
      state = { ...state, storage: "localstorage" };
      emit();
    }
  }
  lsSet(key("shipments"), snapshot.shipments);
  lsSet(key("settings"), snapshot.settings);
  lsSet(key("activity"), snapshot.activity);
  if (!pendingSave) lsRemove(key("journal"));
}

/** Write any change still waiting for the batching delay. */
async function flushSave() {
  if (!pendingSave) return;
  clearTimeout(saveTimer);
  await save();
}

/** Write the signed-in workspace to this browser now, without waiting for the batching delay. */
export const flushWorkspace = () => flushSave();

function set(patch: Partial<State>, log?: { action: string; detail: string }) {
  const activity = log ? [{ id: uid("a"), at: new Date().toISOString(), ...log }, ...state.activity].slice(0, 500) : state.activity;
  state = { ...state, ...patch, activity };
  emit();
  persist();
}

// ─── Actions ───────────────────────────────────────────────────────────────

export const actions = {
  addShipments(records: ShipmentRecord[], detail?: string) {
    if (!records.length) return;
    set({ shipments: [...records, ...state.shipments] }, { action: records.length === 1 ? "Shipment added" : "Shipments imported", detail: detail ?? (records.length === 1 ? `${records[0]!.ref}: ${records[0]!.origin.label} → ${records[0]!.destination.label}` : `${records.length} shipments`) });
  },
  updateShipment(id: string, patch: Partial<ShipmentRecord>) {
    const target = state.shipments.find((item) => item.id === id);
    if (!target) return;
    set({ shipments: state.shipments.map((item) => (item.id === id ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item)) }, { action: "Shipment edited", detail: target.ref });
  },
  removeShipments(ids: string[]) {
    const remove = new Set(ids);
    const removed = state.shipments.filter((item) => remove.has(item.id));
    if (!removed.length) return [];
    set({ shipments: state.shipments.filter((item) => !remove.has(item.id)) }, { action: removed.length === 1 ? "Shipment deleted" : "Shipments deleted", detail: removed.length === 1 ? removed[0]!.ref : `${removed.length} shipments` });
    return removed;
  },
  restoreShipments(records: ShipmentRecord[]) {
    const existing = new Set(state.shipments.map((item) => item.id));
    set({ shipments: [...records.filter((item) => !existing.has(item.id)), ...state.shipments] }, { action: "Deletion undone", detail: `${records.length} restored` });
  },
  replaceAll(records: ShipmentRecord[], detail: string) {
    set({ shipments: records }, { action: "Workspace replaced", detail });
  },
  clearShipments() {
    set({ shipments: [] }, { action: "Workspace cleared", detail: "All shipments removed" });
  },
  updateSettings(patch: Partial<Settings>, detail?: string) {
    const next = { ...state.settings, ...patch };
    const factorChanged = patch.factorSet && patch.factorSet !== state.settings.factorSet;
    set({ settings: next }, detail || factorChanged ? { action: factorChanged ? "Factor set changed" : "Settings updated", detail: detail ?? `Now using ${patch.factorSet}` } : undefined);
  },
  log(action: string, detail: string) {
    set({}, { action, detail });
  },
};

// ─── Derived selectors (memoised so React sees stable references) ──────────

let memo: { shipments?: ShipmentRecord[]; set?: FactorSetId; value: ComputedShipment[] } = { value: [] };
export function selectComputed(current: State): ComputedShipment[] {
  if (memo.shipments !== current.shipments || memo.set !== current.settings.factorSet) {
    memo = { shipments: current.shipments, set: current.settings.factorSet, value: current.shipments.map((record) => compute(record, current.settings.factorSet)) };
  }
  return memo.value;
}

export function useComputed() {
  return useStore(selectComputed);
}

export function useSettings() {
  return useStore((current) => current.settings);
}

// ─── Account sync ──────────────────────────────────────────────────────────

/** The part of the workspace that syncs to a signed-in account. */
export function workspaceSnapshot() {
  return { settings: state.settings, shipments: state.shipments };
}

/** Replace this browser's workspace with the copy from the account. */
export function applyRemoteWorkspace(data: { settings?: Partial<Settings>; shipments?: unknown }, detail: string) {
  const shipments = (Array.isArray(data.shipments) ? data.shipments : []).filter((item): item is ShipmentRecord => !!item && typeof item === "object" && "id" in item && "input" in item && "origin" in item);
  const remote = data.settings ?? {};
  const settings = normaliseSettings(remote);
  set({ shipments, settings }, { action: "Synced from account", detail });
  return shipments.length;
}

// ─── Backup and restore ────────────────────────────────────────────────────

export const BACKUP_VERSION = 1;
export function backupPayload() {
  return { app: "TEMT", version: BACKUP_VERSION, exportedAt: new Date().toISOString(), settings: state.settings, shipments: state.shipments };
}

export function restoreBackup(payload: unknown): { ok: true; count: number } | { ok: false; error: string } {
  if (!payload || typeof payload !== "object") return { ok: false, error: "The file is not a TEMT workspace backup." };
  const data = payload as { app?: string; shipments?: unknown; settings?: Partial<Settings> };
  if (data.app !== "TEMT" || !Array.isArray(data.shipments)) return { ok: false, error: "The file is not a TEMT workspace backup." };
  const shipments = data.shipments.filter((item): item is ShipmentRecord => !!item && typeof item === "object" && "id" in item && "input" in item && "origin" in item);
  set({ shipments, settings: normaliseSettings({ ...state.settings, ...data.settings }) }, { action: "Backup restored", detail: `${shipments.length} shipments` });
  return { ok: true, count: shipments.length };
}
