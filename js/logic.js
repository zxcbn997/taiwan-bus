// Pure rules: no network, storage or page access, so tests/run.sh can check them.

const HOUR = 3600e3;
const STALE_AFTER = 120e3;      // stop showing minutes once the feed is this old
const BUS_SILENT_AFTER = 300e3; // hide a bus that has not reported for this long
const ALERT_LAPSES_AFTER = 3 * HOUR;

// ---------- time and freshness

/** Feed times are Taiwan local time with no zone, e.g. "2026/12/23 10:17:10". */
export function parseFeedTime(text) {
  const m = /^(\d{4})[/-](\d\d)[/-](\d\d) (\d\d):(\d\d):(\d\d)/.exec(text || '');
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], m[4] - 8, +m[5], +m[6]) : NaN;
}

export const isFresh = (updatedAt, now) => now - updatedAt <= STALE_AFTER;

// ---------- arrivals

const NEGATIVE = { '-1': 'notDeparted', '-2': 'notStopping', '-3': 'lastGone', '-4': 'noService' };

/** seconds is the feed's EstimateTime; negative values are status codes. */
export function arrivalStatus(seconds) {
  if (seconds in NEGATIVE) return { kind: NEGATIVE[seconds] };
  if (!(seconds >= 0)) return { kind: 'unknown' };
  if (seconds < 30) return { kind: 'arriving' };
  if (seconds < 60) return { kind: 'soon' };
  return { kind: 'minutes', minutes: Math.floor(seconds / 60) };
}

const arrivalRank = s => (s >= 0 ? s : s === undefined ? 1e9 : 1e6 - s);
export const byArrival = (a, b) => arrivalRank(a) - arrivalRank(b);

// ---------- routes and stops

/** Cut one city's raw feeds down to what the app uses. */
export function slimCity(city, rawRoutes, rawStops) {
  const routes = new Map();
  for (const r of rawRoutes) {
    const plain = r.pathAttributeName === r.nameZh;
    if (routes.has(r.Id) && !plain) continue;
    routes.set(r.Id, {
      id: r.Id, city, name: r.nameZh, nameEn: r.nameEn || r.nameZh, operator: r.providerName || '',
      from: r.departureZh || '', fromEn: r.departureEn || '', to: r.destinationZh || '', toEn: r.destinationEn || '',
      hours: [[r.goFirstBusTime || '', r.goLastBusTime || ''], [r.backFirstBusTime || '', r.backLastBusTime || '']],
    });
  }
  const stops = [];
  for (const s of rawStops) {
    if (!routes.has(s.routeId)) continue;
    stops.push({
      id: s.Id, route: s.routeId, name: s.nameZh, nameEn: s.nameEn || s.nameZh, seq: +s.seqNo,
      dir: +s.goBack, lat: +s.latitude, lon: +s.longitude,
    });
  }
  return { city, routes: [...routes.values()], stops };
}

export function buildIndex(cities) {
  const idx = { routes: new Map(), stops: new Map(), byRoute: new Map() };
  for (const c of cities) {
    for (const r of c.routes) idx.routes.set(r.id, r);
    for (const s of c.stops) {
      idx.stops.set(s.id, s);
      if (!idx.byRoute.has(s.route)) idx.byRoute.set(s.route, []);
      idx.byRoute.get(s.route).push(s);
    }
  }
  for (const list of idx.byRoute.values()) list.sort((a, b) => a.dir - b.dir || a.seq - b.seq);
  return idx;
}

export const stopsOf = (idx, routeId, dir) => (idx.byRoute.get(routeId) || []).filter(s => s.dir === dir);
export const directionsOf = (idx, routeId) => [...new Set((idx.byRoute.get(routeId) || []).map(s => s.dir))];

/** Where a bus going this way is headed. */
export function toward(idx, routeId, dir, lang) {
  const r = idx.routes.get(routeId);
  const zh = dir === 0 ? r.to : r.from, en = dir === 0 ? r.toEn : r.fromEn;
  if (lang === 'en' ? en || zh : zh) return lang === 'en' ? en || zh : zh;
  const last = stopsOf(idx, routeId, dir).pop();
  return last ? (lang === 'en' ? last.nameEn : last.name) : '';
}

// ---------- search

const fold = s => (s || '').normalize('NFKC').toLowerCase().replace(/台/g, '臺').replace(/\s+/g, '');
const leadingNumber = s => { const m = /\d+/.exec(s); return m ? +m[0] : Infinity; };

export function searchRoutes(routes, query) {
  const q = fold(query);
  if (!q) return [];
  const hits = [];
  for (const r of routes) {
    const name = fold(r.name);
    let rank = name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : fold(r.nameEn).includes(q) ? 3 : -1;
    if (rank >= 0) hits.push({ r, rank, name, n: leadingNumber(name) });
  }
  const spelled = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  // Within "anywhere" matches, plain numbers come before lettered routes.
  const plainNumber = h => (/^\d/.test(h.name) ? 0 : 1);
  hits.sort((a, b) => a.rank - b.rank || plainNumber(a) - plainNumber(b) ||
    (a.rank < 2 ? a.n - b.n : 0) || spelled(a.name, b.name));
  return hits.map(h => h.r);
}

/** Keypad keys that still lead to at least one route. */
export function liveKeys(routes, query, keys) {
  const q = fold(query);
  const names = routes.map(r => fold(r.name)).filter(n => n.includes(q));
  return keys.filter(k => names.some(n => n.includes(q + fold(k))));
}

// ---------- nearby

export function distance(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180, x = (lon2 - lon1) * rad * Math.cos((lat1 + lat2) / 2 * rad), y = (lat2 - lat1) * rad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

const SAME_STOP_WITHIN = 300;

/** Stops within `radius` metres, one entry per name, both sides of the road together. */
export function nearby(idx, lat, lon, radius) {
  const near = [];
  for (const s of idx.stops.values()) {
    if (!s.lat || !s.lon) continue;
    const metres = distance(lat, lon, s.lat, s.lon);
    if (metres <= radius) near.push({ s, metres });
  }
  near.sort((a, b) => a.metres - b.metres);
  const groups = [], byName = new Map();
  for (const { s, metres } of near) {
    const same = byName.get(s.name) || [];
    let g = same.find(x => distance(x.lat, x.lon, s.lat, s.lon) <= SAME_STOP_WITHIN);
    if (!g) {
      g = { name: s.name, nameEn: s.nameEn, lat: s.lat, lon: s.lon, metres, stopIds: [] };
      same.push(g); byName.set(s.name, same); groups.push(g);
    }
    g.stopIds.push(s.id);
  }
  return groups;
}

/** Bike or railway stations within `radius` metres, closest first. */
export const nearest = (places, lat, lon, radius) => places
  .map(p => ({ ...p, metres: distance(lat, lon, p.lat, p.lon) }))
  .filter(p => p.metres <= radius).sort((a, b) => a.metres - b.metres);

// ---------- buses on the road

const HIDDEN_STATUS = new Set(['93', '99']); // out of service, chartered

/** Running buses keyed by the stop they are at or have just left. */
export function busesByStop(events, now) {
  const out = {};
  for (const e of events) {
    if (e.DutyStatus === '2' || HIDDEN_STATUS.has(e.BusStatus)) continue;
    if (!(now - parseFeedTime(e.DataTime) <= BUS_SILENT_AFTER)) continue;
    (out[e.StopID] ||= []).push({ plate: e.BusID, atStop: e.CarOnStop === '1', lowFloor: e.CarType === '1' });
  }
  return out;
}

// ---------- YouBike

export const slimBikes = raw => raw.map(s => ({
  id: `b${s.station_no}`, no: s.station_no, name: s.name_tw, nameEn: s.name_en || s.name_tw,
  address: s.address_tw || '', addressEn: s.address_en || s.address_tw || '', lat: +s.lat, lon: +s.lng,
})).filter(s => s.lat && s.lon);

export const bikeCount = s => ({
  open: s.status === 1, bikes: s.available_spaces, electric: s.available_spaces_detail?.eyb || 0, docks: s.empty_spaces,
});

// ---------- trains
// Times are minutes from the start of the railway day. The timetable lists a train under the day it set out,
// so 00:09 on the 23rd's list is really the early hours of the 24th: minute 1449.

const DAY_STARTS_AT = 180; // no train sets out between midnight and three
const DAY = 1440;

export function railwayDay(now) {
  const t = new Date(now + 8 * HOUR - DAY_STARTS_AT * 60e3);
  return { date: t.toISOString().slice(0, 10), minutes: t.getUTCHours() * 60 + t.getUTCMinutes() + DAY_STARTS_AT };
}

const railMinutes = clock => {
  const m = +clock.slice(0, 2) * 60 + +clock.slice(3, 5);
  return m < DAY_STARTS_AT ? m + DAY : m;
};
const notBefore = (minutes, earliest) => (minutes < earliest ? minutes + DAY : minutes);

export const railClock = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function slimTrains(raw) {
  const out = [];
  for (const { DailyTrainInfo: t, OriginStopTime: from, DestinationStopTime: to } of raw) {
    if (t.SuspendedFlag || from.SuspendedFlag || to.SuspendedFlag) continue;
    const depart = railMinutes(from.DepartureTime);
    out.push({
      no: t.TrainNo, type: t.TrainTypeCode, depart, arrive: notBefore(railMinutes(to.ArrivalTime), depart),
      end: t.EndingStationName.Zh_tw, endEn: t.EndingStationName.En,
    });
  }
  return out.sort((a, b) => a.depart - b.depart || a.arrive - b.arrive);
}

/** delayOf(trainNo) is minutes late, or undefined when the train has not been reported. */
export const stillToCome = (trains, minutes, delayOf) => trains.filter(t => t.depart + (delayOf(t.no) || 0) >= minutes);

export function slimTrainStops(raw) {
  let last = 0;
  return raw.map(s => {
    const arrive = notBefore(railMinutes(s.ArrivalTime), last), depart = notBefore(railMinutes(s.DepartureTime), arrive);
    last = depart;
    return { id: s.StationID, name: s.StationName.Zh_tw, nameEn: s.StationName.En, arrive, depart };
  });
}

const TRIP_MARK = { tra: 't', hsr: 'h' }; // both railways call Taipei "1000"
export const tripId = (line, from, to) => `${TRIP_MARK[line]}${from}-${to}`;
export function readTrip(id) {
  const m = /^([th])(\w+)-(\w+)$/.exec(id);
  return m && { line: m[1] === 'h' ? 'hsr' : 'tra', from: m[2], to: m[3] };
}

/** High Speed Rail reports on the whole line, not on each train. Empty means normal service. */
export const hsrNotices = raw => raw.map(a => a.Title).filter(t => t && !t.includes('營運正常'));

/** The time to show at a stop: departure, or arrival where the trip or the train ends. */
export const stopTime = (stops, i, to) => (i === stops.length - 1 || stops[i].id === to ? stops[i].arrive : stops[i].depart);

/** The last stop a train has reached, or null when it has not set out or has finished. */
export function trainPlace(stops, minutes, delay) {
  const t = minutes - delay;
  if (!stops.length || t < stops[0].arrive || t > stops[stops.length - 1].arrive) return null;
  let index = 0;
  while (index + 1 < stops.length && stops[index + 1].arrive <= t) index++;
  return { index, atStop: t <= stops[index].depart };
}

export const slimStations = raw => raw.map(s => ({
  id: s.StationID, name: s.StationName.Zh_tw, nameEn: s.StationName.En, county: s.LocationCity,
  lat: s.StationPosition.PositionLat, lon: s.StationPosition.PositionLon,
}));

export function findStations(stations, query) {
  const q = fold(query);
  return stations.filter(s => fold(s.name).includes(q) || fold(s.nameEn).includes(q));
}

// ---------- alerts

/** secondsAt(stopId) must return undefined when there is no fresh estimate. */
export const dueAlerts = (alerts, secondsAt, now) => currentAlerts(alerts, now).filter(a => {
  const s = secondsAt(a.stopId);
  return s >= 0 && s <= a.minutes * 60;
});

export const currentAlerts = (alerts, now) => alerts.filter(a => now - a.setAt <= ALERT_LAPSES_AFTER);

// ---------- favorites (every function returns a new value)

/** name is null until renamed, so the two starting groups follow the app language. */
export const emptyFavorites = () => ({ groups: [{ id: 'work', name: null }, { id: 'home', name: null }], items: [] });

export const putFavorite = (f, item, groupId) =>
  ({ ...f, items: [...f.items.filter(i => i.stopId !== item.stopId), { ...item, groupId }] });

export const removeFavorite = (f, stopId) => ({ ...f, items: f.items.filter(i => i.stopId !== stopId) });

export const addGroup = (f, name, id) => (name.trim() ? { ...f, groups: [...f.groups, { id, name: name.trim() }] } : f);

export const renameGroup = (f, id, name) =>
  (name.trim() ? { ...f, groups: f.groups.map(g => (g.id === id ? { ...g, name: name.trim() } : g)) } : f);

/** Its stops move to the first group left. The last group stays. */
export function deleteGroup(f, id) {
  const groups = f.groups.filter(g => g.id !== id);
  if (!groups.length) return f;
  return { groups, items: f.items.map(i => (i.groupId === id ? { ...i, groupId: groups[0].id } : i)) };
}

/** item.kind is 'bike' or 'train'; bus stops have none. The feeds can renumber stops; find the same stop again by route name, direction and stop name. */
export function resolveFavorite(idx, item) {
  if (item.kind || idx.stops.has(item.stopId)) return item;
  for (const r of idx.routes.values()) {
    if (r.name !== item.route || r.city !== item.city) continue;
    const s = stopsOf(idx, r.id, item.dir).find(x => x.name === item.stop);
    if (s) return { ...item, stopId: s.id, routeId: r.id };
  }
  return item;
}
