// Taipei and New Taipei open bus data: download, daily cache, and live polling.
import { slimCity, buildIndex, parseFeedTime, isFresh, busesByStop } from './logic.js';

const BASE = { tp: 'https://tcgbusfs.blob.core.windows.net/blobbus/', nt: 'https://tcgbusfs.blob.core.windows.net/ntpcbus/' };
export const CITIES = Object.keys(BASE);
const DAY = 24 * 3600e3, POLL = 20e3, RETRY = 10e3;

async function getFeed(city, name) {
  const res = await fetch(`${BASE[city]}${name}.gz`, { cache: 'no-cache', signal: AbortSignal.timeout(30e3) });
  if (!res.ok) throw new Error(`${name} ${res.status}`);
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json();
}

// ---------- routes and stops, kept on the device for a day

function idb(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('bus', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', mode), req = run(tx.objectStore('kv'));
      tx.oncomplete = () => { open.result.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { open.result.close(); reject(tx.error); };
    };
  });
}

async function downloadNetwork() {
  const cities = await Promise.all(CITIES.map(async c => {
    const [routes, stops] = await Promise.all([getFeed(c, 'GetRoute'), getFeed(c, 'GetStop')]);
    return slimCity(c, routes.BusInfo, stops.BusInfo);
  }));
  // Caching is a convenience: private windows can refuse it and the app still works.
  await idb('readwrite', s => s.put({ savedAt: Date.now(), cities }, 'network')).catch(() => {});
  return buildIndex(cities);
}

/** Calls onReady with the saved copy at once if there is one, and again after a newer download. */
export async function loadNetwork(onReady) {
  const saved = await idb('readonly', s => s.get('network')).catch(() => null);
  if (saved) onReady(buildIndex(saved.cities));
  if (saved && Date.now() - saved.savedAt < DAY) return;
  try { onReady(await downloadNetwork()); } catch (e) { if (!saved) throw e; }
}

// ---------- live arrivals

export function createLive({ onChange, keepRunningHidden }) {
  const state = Object.fromEntries(CITIES.map(c => [c, { seconds: null, buses: {}, updatedAt: NaN, failed: false }]));
  let want = { cities: [], buses: false }, timer = 0, busy = false, again = false;

  async function refreshCity(c, withBuses) {
    const s = state[c];
    try {
      const [est, ev] = await Promise.all([getFeed(c, 'GetEstimateTime'), withBuses ? getFeed(c, 'GetBusEvent') : null]);
      const seconds = new Map();
      for (const e of est.BusInfo) seconds.set(+e.StopID, +e.EstimateTime);
      s.seconds = seconds;
      s.updatedAt = parseFeedTime(est.EssentialInfo.UpdateTime);
      s.buses = ev ? busesByStop(ev.BusInfo, Date.now()) : {};
      s.failed = false;
    } catch { s.failed = true; }
  }

  async function refresh() {
    if (busy) { again = true; return; }
    clearTimeout(timer);
    if (!want.cities.length) return;
    busy = true;
    const { cities, buses } = want;
    onChange();
    await Promise.all(cities.map(c => refreshCity(c, buses)));
    busy = false;
    onChange();
    if (again) { again = false; return refresh(); }
    if (document.hidden && !keepRunningHidden()) return;
    timer = setTimeout(refresh, cities.some(c => state[c].failed) ? RETRY : POLL);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
    else if (!keepRunningHidden()) clearTimeout(timer);
  });
  addEventListener('online', refresh);

  const usable = c => state[c].seconds && isFresh(state[c].updatedAt, Date.now());
  return {
    refresh,
    /** Say what the current screen needs; fetches straight away if that is new. */
    watch(cities, buses) {
      const isNew = cities.some(c => !want.cities.includes(c)) || (buses && !want.buses);
      want = { cities, buses };
      if (isNew) refresh();
    },
    /** Seconds to arrival, or undefined when there is nothing fresh to show. */
    secondsAt(stopId) {
      for (const c of CITIES) if (usable(c) && state[c].seconds.has(stopId)) return state[c].seconds.get(stopId);
      return undefined;
    },
    busesAt(stopId) {
      for (const c of CITIES) if (usable(c) && state[c].buses[stopId]) return state[c].buses[stopId];
      return [];
    },
    health() {
      const need = want.cities.map(c => ({ city: c, ...state[c] }));
      return {
        busy,
        waiting: need.some(s => !s.seconds && !s.failed),
        failed: need.filter(s => s.failed || (s.seconds && !isFresh(s.updatedAt, Date.now()))).map(s => s.city),
        updatedAt: Math.min(...need.filter(s => s.seconds).map(s => s.updatedAt)),
      };
    },
  };
}
