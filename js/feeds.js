// Everything the app downloads: buses, YouBike, Taiwan Railway (tra) and High Speed Rail (hsr). Lists are kept for a day; live numbers are polled.
import {
  slimCity, buildIndex, parseFeedTime, isFresh, busesByStop,
  slimBikes, bikeCount, slimStations, slimTrains, slimTrainStops, hsrNotices,
} from './logic.js';

const BUS = { tp: 'https://tcgbusfs.blob.core.windows.net/blobbus/', nt: 'https://tcgbusfs.blob.core.windows.net/ntpcbus/' };
const BIKE = 'https://apis.youbike.com.tw/';
const RAIL = { tra: 'https://ptx.transportdata.tw/MOTC/v2/Rail/TRA/', hsr: 'https://ptx.transportdata.tw/MOTC/v2/Rail/THSR/' };
export const CITIES = Object.keys(BUS);
const DAY = 24 * 3600e3, POLL = 20e3, RETRY = 10e3;
const SLOW = 55e3;       // bikes and train delays only change about once a minute at the source
const BIKES_PER_ASK = 20; // the YouBike service answers for at most this many stations at once

async function ask(url, options) {
  const res = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(30e3), ...options });
  if (!res.ok) throw Object.assign(new Error(`${res.status} ${url}`), { status: res.status });
  return res;
}
const getJson = async (url, options) => (await ask(url, options)).json();
async function getBus(city, name) {
  const res = await ask(`${BUS[city]}${name}.gz`);
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json();
}
const getRail = (line, path) => getJson(`${RAIL[line]}${path}?$format=JSON`);

// ---------- lists kept on the device for a day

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

/** Calls onReady with the saved copy at once if there is one, and again after a newer download. */
async function daily(key, download, onReady) {
  const saved = await idb('readonly', s => s.get(key)).catch(() => null);
  if (saved) onReady(saved.value ?? saved.cities); // copies saved before YouBike was added use `cities`
  if (saved && Date.now() - saved.savedAt < DAY) return;
  try {
    const value = await download();
    // Keeping a copy is a convenience: private windows can refuse it and the app still works.
    await idb('readwrite', s => s.put({ savedAt: Date.now(), value }, key)).catch(() => {});
    onReady(value);
  } catch (e) { if (!saved) throw e; }
}

export const loadNetwork = onReady => daily('network', () => Promise.all(CITIES.map(async c => {
  const [routes, stops] = await Promise.all([getBus(c, 'GetRoute'), getBus(c, 'GetStop')]);
  return slimCity(c, routes.BusInfo, stops.BusInfo);
})), cities => onReady(buildIndex(cities)));
export const loadBikes = onReady => daily('bikes', async () => slimBikes(await getJson(`${BIKE}json/station-yb2.json`)), onReady);
export const loadStations = (line, onReady) => daily(`stations-${line}`, async () => slimStations(await getRail(line, 'Station')), onReady);

// ---------- timetables, fetched when first asked for

export function createTimetables(onChange) {
  const tables = new Map();
  /** { data } once loaded, { loading } meanwhile, { failedAt } after a failure; the screen is told to ask again once a retry is due. */
  function table(line, path, slim) {
    const key = `${line}/${path}`, known = tables.get(key);
    if (known && (known.data || known.loading || Date.now() - known.failedAt < RETRY)) return known;
    const t = { loading: true, failedAt: known?.failedAt };
    tables.set(key, t);
    getRail(line, path).catch(e => { if (e.status === 400) return []; throw e; }) // a day whose timetable is not out yet
      .then(raw => { t.data = slim(raw); }).catch(() => { t.failedAt = Date.now(); setTimeout(onChange, RETRY + 50); })
      .finally(() => { t.loading = false; onChange(); });
    return t;
  }
  return {
    between: (line, from, to, date) => table(line, `DailyTimetable/OD/${from}/to/${to}/${date}`, slimTrains),
    run: (line, no, date) => table(line, `DailyTimetable/TrainNo/${no}/TrainDate/${date}`,
      ([t]) => ({ type: t?.DailyTrainInfo.TrainTypeCode, stops: slimTrainStops(t?.StopTimes || []) })),
  };
}

// ---------- live numbers

const NOTHING = { cities: [], buses: false, bikes: [], tra: false, hsr: false };

export function createLive({ onChange, keepRunningHidden }) {
  const state = Object.fromEntries([...CITIES, 'bike', 'tra', 'hsr'].map(k => [k, { values: null, buses: {}, updatedAt: NaN, failed: false }]));
  let want = NOTHING, timer = 0, busy = false, again = false;

  const sources = () => [...want.cities, ...(want.bikes.length ? ['bike'] : []), ...['tra', 'hsr'].filter(k => want[k])];

  async function loadCity(c) {
    const [est, ev] = await Promise.all([getBus(c, 'GetEstimateTime'), want.buses ? getBus(c, 'GetBusEvent') : null]);
    return {
      values: new Map(est.BusInfo.map(e => [+e.StopID, +e.EstimateTime])),
      buses: ev ? busesByStop(ev.BusInfo, Date.now()) : {},
      updatedAt: parseFeedTime(est.EssentialInfo.UpdateTime),
    };
  }
  async function loadBikeCounts() {
    const pages = [];
    for (let i = 0; i < want.bikes.length; i += BIKES_PER_ASK) pages.push(want.bikes.slice(i, i + BIKES_PER_ASK));
    const answers = await Promise.all(pages.map(station_no => getJson(`${BIKE}tw2/parkingInfo`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ station_no }) })));
    if (answers.some(a => a.retCode !== 1)) throw new Error('YouBike');
    return { values: new Map(answers.flatMap(a => a.retVal.data).map(s => [s.station_no, bikeCount(s)])), updatedAt: Date.now() };
  }
  async function loadDelays() {
    return { values: new Map((await getRail('tra', 'LiveTrainDelay')).map(t => [t.TrainNo, t.DelayTime])), updatedAt: Date.now() };
  }

  async function loadNotices() {
    return { values: new Map([['notices', hsrNotices(await getRail('hsr', 'AlertInfo'))]]), updatedAt: Date.now() };
  }
  const load = k => (CITIES.includes(k) ? loadCity(k) : { bike: loadBikeCounts, tra: loadDelays, hsr: loadNotices }[k]());

  const missing = k => !state[k].values || (k === 'bike' && want.bikes.some(no => !state.bike.values.has(no)));
  const due = (k, force) => force || CITIES.includes(k) || state[k].failed || missing(k) || Date.now() - state[k].updatedAt > SLOW;

  async function refresh(force = false) {
    if (busy) { again = true; return; }
    clearTimeout(timer);
    if (!sources().length) return;
    busy = true;
    onChange();
    await Promise.all(sources().filter(k => due(k, force)).map(async k => {
      try {
        Object.assign(state[k], await load(k), { failed: false });
      } catch { state[k].failed = true; }
    }));
    busy = false;
    onChange();
    if (again) { again = false; return refresh(); }
    if (document.hidden && !keepRunningHidden()) return;
    timer = setTimeout(refresh, sources().some(k => state[k].failed) ? RETRY : POLL);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
    else if (!keepRunningHidden()) clearTimeout(timer);
  });
  addEventListener('online', () => refresh());

  const usable = k => state[k].values && isFresh(state[k].updatedAt, Date.now());
  const read = (k, id) => (usable(k) ? state[k].values.get(id) : undefined);
  return {
    refresh: () => refresh(true),
    /** Say what the current screen needs; fetches straight away if that is new. */
    watch(next) {
      const before = sources(), hadBuses = want.buses;
      want = { ...NOTHING, ...next };
      if (sources().some(k => !before.includes(k) || missing(k)) || (want.buses && !hadBuses)) refresh();
    },
    /** All of these are undefined when there is nothing fresh to show. */
    secondsAt: stopId => CITIES.map(c => read(c, stopId)).find(s => s !== undefined),
    bikesAt: no => read('bike', no),
    /** Minutes late, for Taiwan Railway trains that have been reported. */
    delayOf: trainNo => read('tra', trainNo),
    /** What is wrong on High Speed Rail; empty when service is normal. */
    hsrNotices: () => read('hsr', 'notices'),
    busesAt(stopId) {
      for (const c of CITIES) if (usable(c) && state[c].buses[stopId]) return state[c].buses[stopId];
      return [];
    },
    health() {
      const need = sources();
      return {
        busy,
        waiting: need.some(k => missing(k) && !state[k].failed),
        failed: need.filter(k => state[k].failed || (state[k].values && !usable(k))),
        updatedAt: Math.min(...need.filter(k => state[k].values).map(k => state[k].updatedAt)),
      };
    },
  };
}
