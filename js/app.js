import * as L from './logic.js';
import { CITIES, loadNetwork, loadBikes, createLive } from './feeds.js';
import { keyNames } from './i18n.js';
import { store } from './store.js';
import { createMap } from './map.js';
import { createTrains } from './trains.js';
import { $, esc, w, en, pick, setHtml, I, badge, lineColour, note, head, switcher } from './ui.js';

const MAIN_STATION = { lat: 25.0478, lon: 121.5171 };
const RADIUS = 500, MAX_NEARBY = 40, ALERT_MINUTES = [3, 5, 10, 15];

let idx = null, networkFailed = false;
let bikes = null, bikesFailed = false;
let here = null, locating = false, noLocation = false; // the person's position: memory only
let centre = null, map = null, query = '', typing = false;
let screen = { update() {} };

const live = createLive({ onChange: onLive, keepRunningHidden: () => store.alerts.length > 0 });
const trains = createTrains({ live, watch, onChange: onLive, starButton, openSheet, closeSheet: () => $('#sheet').close(), render, here: () => here });

// ---------- shared pieces

const routeName = r => pick(r.name, r.nameEn);
const stopName = s => pick(s.name, s.nameEn);

function etaHtml(stopId) {
  const s = L.arrivalStatus(live.secondsAt(stopId));
  if (s.kind === 'minutes') return `<span class="eta"><b>${s.minutes}</b> ${w().min}</span>`;
  if (s.kind === 'unknown') return unknown();
  const urgent = s.kind === 'arriving' || s.kind === 'soon';
  return `<span class="eta ${urgent ? s.kind : 'quiet'}">${w()[s.kind]}</span>`;
}
const unknown = () => `<span class="eta quiet">${live.health().waiting ? w().loading : w().unknown}</span>`;
const eta = stopId => `<span class="when" data-eta="${stopId}">${etaHtml(stopId)}</span>`;

function countsHtml(no) {
  const c = live.bikesAt(no);
  if (!c) return unknown();
  if (!c.open) return `<span class="eta quiet">${w().suspended}</span>`;
  const count = (n, label) => `<span class="count ${n ? '' : 'none'}"><b>${n}</b>${label}</span>`;
  return count(c.bikes, w().canRent) + count(c.docks, w().canReturn);
}
const counts = no => `<span class="when counts" data-bike="${no}">${countsHtml(no)}</span>`;

/** Ids: bus stops are numbers, "b…" is a YouBike station, "t…" and "h…" are train trips. */
const idOf = text => (/^\d+$/.test(text) ? +text : text);
const favOf = id => store.favorites.items.find(i => i.stopId === id);
const alertOf = id => store.alerts.find(a => a.stopId === id);

function starButton(id, name) {
  const on = !!favOf(id);
  return `<button class="act ${on ? 'on' : ''}" data-do="star" data-id="${id}" data-name="${esc(name)}" aria-label="${esc(on ? w().savedStop(name) : w().saveStop(name))}">${I.star(on)}</button>`;
}
function bellButton(id, name) {
  const on = !!alertOf(id);
  return `<button class="act ${on ? 'on' : ''}" data-do="bell" data-id="${id}" data-name="${esc(name)}" aria-label="${esc(on ? w().alertOn(name) : w().alertStop(name))}">${I.bell(on)}</button>`;
}
const actions = (id, name) => starButton(id, name) + bellButton(id, name);

const link = {
  route: (r, dir, stopId) => `#/route/${r}/${dir}${stopId ? '/' + stopId : ''}`,
  stop: g => `#/stop/${encodeURIComponent(g.name)}/${g.lat}/${g.lon}`,
  bike: b => `#/near/bike/${b.lat}/${b.lon}`,
};

/** Everything a favorite or alert needs to show itself before any list has loaded. */
function snapshot(id) {
  const saved = favOf(id) || alertOf(id);
  if (typeof id === 'string') {
    if (L.readTrip(id)) return trains.snapshot(id) || saved;
    const b = bikes?.find(x => x.id === id);
    return b ? { kind: 'bike', stopId: id, no: b.no, stop: b.name, stopEn: b.nameEn, lat: b.lat, lon: b.lon } : saved;
  }
  const s = idx?.stops.get(id);
  if (!s) return saved;
  const r = idx.routes.get(s.route);
  return {
    stopId: id, routeId: r.id, city: r.city, dir: s.dir, route: r.name, routeEn: r.nameEn, stop: s.name, stopEn: s.nameEn,
    toward: L.toward(idx, r.id, s.dir, 'zh'), towardEn: L.toward(idx, r.id, s.dir, 'en'),
  };
}

/** Live data for this screen, plus whatever waiting alerts need. */
function watch({ cities = [], ...rest }) {
  live.watch({ cities: [...new Set([...cities, ...store.alerts.map(a => a.city)])], ...rest });
}

/** Shows progress or failure in place of a screen that needs the bus routes. */
function needsNetwork() {
  if (idx) return false;
  $('#view').innerHTML = networkFailed
    ? note(w().networkDown, '', `<button class="primary" data-do="reload">${w().retry}</button>`)
    : note(w().loadingNetwork);
  return true;
}

// ---------- favorites

const groupName = g => g.name ?? w()[g.id];

function favoriteRow(i) {
  const name = pick(i.stop, i.stopEn);
  if (i.kind === 'train') {
    const next = trains.nextTrain(i);
    return `<li class="row" data-trip="${i.stopId}"><span class="when">${next.when}</span><a class="what" href="${trains.link(i)}">${trains.lineBadge(i)}<span class="text">${next.text}</span></a>
      ${starButton(i.stopId, w().trip(pick(i.fromName, i.fromNameEn), pick(i.toName, i.toNameEn)))}</li>`;
  }
  if (i.kind === 'bike') {
    return `<li class="row">${counts(i.no)}<a class="what" href="${link.bike(i)}" aria-label="${esc(w().showBike(name))}"><span class="text"><strong>${esc(name)}</strong><span>YouBike</span></span></a>${starButton(i.stopId, name)}</li>`;
  }
  return `<li class="row">${eta(i.stopId)}<a class="what" href="${link.route(i.routeId, i.dir, i.stopId)}">${badge(i.route, i.routeEn)}<span class="text"><strong>${esc(name)}</strong><span>${esc(w().to(pick(i.toward, i.towardEn)))}</span></span></a>${bellButton(i.stopId, name)}${starButton(i.stopId, name)}</li>`;
}

function favoritesScreen() {
  head({ title: w().app });
  const { groups, items } = store.favorites;
  watch({ cities: items.filter(i => !i.kind).map(i => i.city), bikes: items.filter(i => i.kind === 'bike').map(i => i.no), tra: items.some(i => i.kind === 'train' && i.line !== 'hsr'), hsr: items.some(i => i.line === 'hsr') });
  if (!items.length) {
    $('#view').innerHTML = note(w().favEmpty, w().favEmptyHow, `<a class="primary" href="#/search">${w().findRoute}</a>`);
    return {};
  }
  $('#view').innerHTML = groups.map(g => {
    const mine = items.filter(i => i.groupId === g.id);
    return `<section><div class="grouphead"><h2>${esc(groupName(g))}</h2><button class="act" data-do="group" data-id="${esc(g.id)}" aria-label="${esc(w().groupOptions(groupName(g)))}">${I.more}</button></div>
      ${mine.length ? `<ul class="list">${mine.map(favoriteRow).join('')}</ul>` : `<p class="hint">${w().groupEmpty}</p>`}</section>`;
  }).join('');
  return {
    update() {
      for (const row of document.querySelectorAll('[data-trip]')) {
        const next = trains.nextTrain(favOf(row.dataset.trip));
        setHtml(row.querySelector('.when'), next.when);
        setHtml(row.querySelector('.text'), next.text);
      }
    },
  };
}

// ---------- nearby: bus stops or YouBike stations

function locate(recentre) {
  if (!navigator.geolocation) { noLocation = true; return; }
  locating = true;
  navigator.geolocation.getCurrentPosition(p => {
    here = { lat: p.coords.latitude, lon: p.coords.longitude };
    locating = noLocation = false;
    if (recentre) centre = here;
    if (map) { map.setHere(here); if (recentre) map.moveTo(here); }
    screen.moved?.();
  }, () => { locating = false; noLocation = !here; screen.moved?.(); }, { enableHighAccuracy: true, timeout: 12e3, maximumAge: 30e3 });
}

function nearbyScreen([mode, lat, lon]) {
  const forBikes = mode === 'bike';
  head({ title: w().near, extra: switcher('mode', [{ id: 'bus', label: w().bus, on: !forBikes }, { id: 'bike', label: w().bike, on: forBikes }]) });
  if (+lat && +lon) centre = { lat: +lat, lon: +lon };
  if (!forBikes) { if (needsNetwork()) return {}; watch({ cities: CITIES }); }
  $('#view').innerHTML = `<div class="near"><div class="mapbox"><div id="map"></div><button class="locate" data-do="locate" aria-label="${w().locate}">${I.near}</button></div><div class="nearlist"><div id="nearhead"></div><ul class="list" id="nearrows"></ul></div></div>`;
  if (!here && !noLocation) locate(!centre);

  const list = forBikes ? bikeList() : busList();
  const moved = () => {
    const c = centre || MAIN_STATION, atMe = here && L.distance(c.lat, c.lon, here.lat, here.lon) < 60;
    const problem = locating ? w().locating : noLocation ? w().noLocation : '';
    const empty = list.find(c);
    $('#nearhead').innerHTML = `<h2>${list.titles[atMe ? 0 : centre ? 1 : 2]}</h2>${problem ? `<p class="hint">${problem}</p>` : ''}${empty ? `<p class="hint">${empty}</p>` : ''}`;
    map?.setStops(list.markers());
  };
  moved();
  createMap($('#map'), centre || MAIN_STATION, c => { centre = c; moved(); }).then(m => {
    if (!m.alive()) return;
    map = m;
    if (here) m.setHere(here);
    if (centre) m.moveTo(centre);
    moved();
  }).catch(() => { const box = $('#map'); if (box) box.innerHTML = `<p class="hint">${w().mapDown}</p>`; });
  return { moved, update: () => { list.update(); if (list.liveMarkers) map?.setStops(list.markers()); }, leave() { map?.destroy(); map = null; } };
}

// Each list finds what is near a point (returning a message when there is nothing), and says what goes on the map.

function busList() {
  let groups = [];
  const soonest = g => g.stopIds.map(id => ({ id, s: live.secondsAt(id) })).sort((a, b) => L.byArrival(a.s, b.s))[0].id;
  const detail = g => {
    const id = soonest(g), s = idx.stops.get(id), r = idx.routes.get(s.route);
    const routes = new Set(g.stopIds.map(x => idx.stops.get(x).route)).size;
    const next = live.secondsAt(id) >= 0 ? `${routeName(r)} ${w().to(L.toward(idx, r.id, s.dir, store.lang))}` : '';
    return { id, html: `<strong>${esc(stopName(g))}</strong><span>${esc(next || w().andMore(routes))}</span>` };
  };
  return {
    titles: [w().nearYou, w().nearCentre, w().nearMain],
    find(c) {
      groups = L.nearby(idx, c.lat, c.lon, RADIUS).slice(0, MAX_NEARBY);
      $('#nearrows').innerHTML = groups.map((g, i) => {
        const d = detail(g);
        return `<li class="row" data-i="${i}">${eta(d.id)}<a class="what" href="${link.stop(g)}"><span class="text">${d.html}</span><span class="far">${w().metres(Math.round(g.metres / 10) * 10)}</span></a></li>`;
      }).join('');
      return groups.length ? '' : w().nearNone;
    },
    markers: () => groups.map(g => ({ lat: g.lat, lon: g.lon, label: stopName(g), pick: () => { location.hash = link.stop(g); } })),
    update() {
      for (const row of document.querySelectorAll('#nearrows .row')) {
        const d = detail(groups[row.dataset.i]);
        row.querySelector('.when').dataset.eta = d.id;
        setHtml(row.querySelector('.text'), d.html);
      }
    },
  };
}

function bikeList() {
  let near = [];
  const electric = no => { const n = live.bikesAt(no)?.electric; return n ? w().electric(n) : ''; };
  const choose = id => {
    document.querySelectorAll('#nearrows .target').forEach(r => r.classList.remove('target'));
    const row = document.querySelector(`#nearrows [data-row="${id}"]`);
    row?.classList.add('target'); row?.scrollIntoView({ block: 'center' });
  };
  return {
    titles: [w().bikesNearYou, w().bikesNearCentre, w().bikesNearMain],
    liveMarkers: true,
    find(c) {
      if (!bikes) {
        watch({});
        if (!bikesFailed) fetchBikes();
        return bikesFailed ? `${w().bikesDown} <button class="textbtn" data-do="retrybikes">${w().retry}</button>` : w().loadingBikes;
      }
      near = L.nearest(bikes, c.lat, c.lon, RADIUS).slice(0, MAX_NEARBY);
      watch({ bikes: near.map(b => b.no) });
      $('#nearrows').innerHTML = near.map(b => `<li class="row" data-row="${b.id}">${counts(b.no)}<span class="what"><span class="text"><strong>${esc(stopName(b))}</strong><span>${esc(w().bikeAt(Math.round(b.metres / 10) * 10, pick(b.address, b.addressEn)))}</span><span data-electric="${b.no}">${electric(b.no)}</span></span></span>${starButton(b.id, stopName(b))}</li>`).join('');
      return near.length ? '' : w().noBikes;
    },
    markers: () => near.map(b => {
      const c = live.bikesAt(b.no);
      return { lat: b.lat, lon: b.lon, label: stopName(b), text: c ? (c.open ? c.bikes : '–') : '', empty: !!c && !(c.open && c.bikes), pick: () => choose(b.id) };
    }),
    update() { document.querySelectorAll('[data-electric]').forEach(el => { el.textContent = electric(el.dataset.electric); }); },
  };
}

let fetchingBikes = false;
function fetchBikes() {
  if (fetchingBikes) return;
  fetchingBikes = true;
  loadBikes(list => { const first = !bikes; bikes = list; if (first) screen.moved?.(); })
    .catch(() => { bikesFailed = true; screen.moved?.(); }).finally(() => { fetchingBikes = false; });
}

// ---------- one stop, every bus

function stopScreen([name, lat, lon]) {
  if (needsNetwork()) { head({ title: esc(name), back: true }); return {}; }
  const group = L.nearby(idx, +lat, +lon, 300).find(g => g.name === name);
  head({ title: esc(group ? stopName(group) : name), back: true });
  const stops = group ? group.stopIds.map(id => idx.stops.get(id)) : [];
  watch({ cities: stops.map(s => idx.routes.get(s.route).city) });
  $('#view').innerHTML = `<ul class="list" id="arrivals">${stops.map(s => {
    const r = idx.routes.get(s.route);
    return `<li class="row" data-stop="${s.id}">${eta(s.id)}<a class="what" href="${link.route(r.id, s.dir, s.id)}">${badge(r.name, r.nameEn)}<span class="text"><span>${esc(w().to(L.toward(idx, r.id, s.dir, store.lang)))}</span></span></a>${actions(s.id, stopName(s))}</li>`;
  }).join('')}</ul>`;
  const update = () => {
    const list = $('#arrivals'), now = [...list.children];
    const sorted = [...now].sort((a, b) => L.byArrival(live.secondsAt(+a.dataset.stop), live.secondsAt(+b.dataset.stop)));
    if (sorted.some((el, i) => el !== now[i])) list.append(...sorted);
  };
  update();
  return { update };
}

// ---------- search

const PREFIX = ['紅', '藍', '綠', '棕', '橘', '小', 'F', '幹線'];
const PAD = [['紅', '藍', '1', '2', '3'], ['綠', '棕', '4', '5', '6'], ['橘', '小', '7', '8', '9'], ['F', '幹線', 'abc', '0', 'del']];

function searchScreen() {
  head({ title: w().search });
  if (needsNetwork()) return {};
  watch({});
  const routes = [...idx.routes.values()];
  $('#view').innerHTML = `<div class="search"><div id="results"></div><div class="dock">
    <div class="field"><input id="q" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" inputmode="${typing ? 'text' : 'none'}" placeholder="${w().searchHint}" aria-label="${w().searchHint}" value="${esc(query)}"><button class="textbtn" data-do="clear">${w().clear}</button></div>
    <div class="pad">${PAD.flat().map(k => k === 'abc' ? `<button class="key word" data-do="abc">${typing ? w().keypad : w().keyboard}</button>`
      : k === 'del' ? `<button class="key" data-do="del" aria-label="${w().erase}">${I.erase}</button>`
      : `<button class="key ${PREFIX.includes(k) ? 'word' : ''} ${lineColour(k)}" data-do="key" data-key="${k}">${en() ? keyNames[k] || k : k}</button>`).join('')}</div></div></div>`;
  const input = $('#q');
  const show = () => {
    query = input.value;
    const hits = L.searchRoutes(routes, query), liveSet = new Set(L.liveKeys(routes, query, PAD.flat()));
    $('#results').innerHTML = !query.trim() ? note(w().searchHint, w().searchHow) : !hits.length ? note(w().noRoute(query))
      : `<ul class="list">${hits.slice(0, 80).map(r => `<li class="row"><a class="what" href="${link.route(r.id, L.directionsOf(idx, r.id)[0] ?? 0)}">${badge(r.name, r.nameEn)}<span class="text"><strong>${esc(pick(r.from, r.fromEn))}${r.from && r.to ? ' – ' : ''}${esc(pick(r.to, r.toEn))}</strong><span>${w()[r.city]}</span></span></a></li>`).join('')}</ul>`;
    document.querySelectorAll('.key[data-key]').forEach(b => { b.disabled = !liveSet.has(b.dataset.key); });
  };
  input.addEventListener('input', () => { show(); $('#results').scrollTop = 0; });
  show();
  const set = v => { input.value = v; show(); $('#results').scrollTop = 0; };
  return {
    key: k => set(input.value + k),
    del: () => set([...input.value].slice(0, -1).join('')),
    clear: () => set(''),
    abc() { typing = !typing; render(); if (typing) $('#q').focus(); },
  };
}

// ---------- one route

const clock = t => (/^\d{4}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2)}` : t);

function routeScreen([routeId, dirText, stopText]) {
  routeId = +routeId;
  if (needsNetwork()) { head({ title: '', back: true }); return {}; }
  const r = idx.routes.get(routeId), dirs = L.directionsOf(idx, routeId);
  if (!r || !dirs.length) {
    head({ title: r ? esc(routeName(r)) : '', back: true });
    $('#view').innerHTML = note(w().routeGone, '', `<a class="primary" href="#/search">${w().findRoute}</a>`);
    return {};
  }
  const dir = dirs.includes(+dirText) ? +dirText : dirs[0], stops = L.stopsOf(idx, routeId, dir);
  const [first, last] = r.hours[dir] || [];
  head({
    title: esc(routeName(r)), back: true,
    extra: switcher('dir', dirs.map(d => ({ id: d, label: w().to(L.toward(idx, routeId, d, store.lang)), on: d === dir }))),
  });
  watch({ cities: [r.city], buses: true });

  const close = here && stops.map(s => ({ s, m: L.distance(here.lat, here.lon, s.lat, s.lon) })).sort((a, b) => a.m - b.m)[0];
  const nearestId = close && close.m < 1000 ? close.s.id : null, targetId = +stopText || nearestId;
  const buses = id => {
    const list = live.busesAt(id);
    return {
      road: list.slice(0, 1).map(b => `<span class="bus ${b.atStop ? '' : 'left'}">${I.bus}</span>`).join(''),
      text: list.map(b => `<span class="plate">${esc(b.plate)}</span><span>${[b.atStop ? '' : w().left, b.lowFloor ? w().lowFloor : ''].filter(Boolean).join(en() ? ', ' : '，')}</span>`).join(' '),
    };
  };
  $('#view').innerHTML = `${first && last ? `<p class="hours">${esc(w().firstLast(clock(first), clock(last)))}</p>` : ''}<ol class="list route">${stops.map(s => {
    const b = buses(s.id);
    return `<li class="row ${s.id === targetId ? 'target' : ''}" data-stop="${s.id}">${eta(s.id)}<span class="road">${b.road}</span>
      <a class="what" href="${link.stop(s)}" aria-label="${esc(w().allBuses(stopName(s)))}"><span class="text"><strong>${esc(stopName(s))}</strong>${s.id === nearestId ? `<span>${w().nearest}</span>` : ''}<span class="buses">${b.text}</span></span></a>${actions(s.id, stopName(s))}</li>`;
  }).join('')}</ol>`;
  $('.row.target')?.scrollIntoView({ block: 'center' });
  return {
    update() {
      for (const row of document.querySelectorAll('.route .row')) {
        const b = buses(+row.dataset.stop);
        row.querySelector('.road').innerHTML = b.road;
        row.querySelector('.buses').innerHTML = b.text;
      }
    },
  };
}

// ---------- sheets for the star, bell and group buttons

const sheet = $('#sheet');
function openSheet(title, body) {
  sheet.innerHTML = `<h2>${esc(title)}</h2>${body}<button class="textbtn" data-do="closesheet">${w().close}</button>`;
  if (!sheet.open) sheet.showModal();
}
function about(i) {
  const [mark, lines] = i.kind === 'train' ? [trains.lineBadge(i), [w().trip(pick(i.fromName, i.fromNameEn), pick(i.toName, i.toNameEn))]]
    : i.kind === 'bike' ? [badge('YouBike'), [pick(i.stop, i.stopEn)]]
    : [badge(i.route, i.routeEn), [w().to(pick(i.toward, i.towardEn)), pick(i.stop, i.stopEn)]];
  return `<p class="about">${mark} <span>${lines.map(esc).join('<br>')}</span></p>`;
}
const addField = (doWhat, id, value, label) => `<form class="inline" data-form="${doWhat}" data-id="${esc(id)}"><input name="name" maxlength="20" required value="${esc(value)}" placeholder="${w().newGroup}" aria-label="${w().newGroup}"><button class="secondary">${label}</button></form>`;

function starSheet(stopId) {
  const i = snapshot(stopId), now = favOf(stopId)?.groupId;
  openSheet(w().saveTo, about(i) + `<div class="choices">${store.favorites.groups.map(g => `<button class="choice" data-do="savein" data-id="${stopId}" data-group="${esc(g.id)}" aria-pressed="${g.id === now}">${esc(groupName(g))}</button>`).join('')}</div>` +
    addField('newgroup', stopId, '', w().add) + (now ? `<button class="danger" data-do="unsave" data-id="${stopId}">${w().remove}</button>` : ''));
}
function bellSheet(stopId) {
  const i = snapshot(stopId), now = alertOf(stopId)?.minutes;
  openSheet(w().alertWhen, about(i) + `<div class="choices four">${ALERT_MINUTES.map(m => `<button class="choice" data-do="setalert" data-id="${stopId}" data-min="${m}" aria-pressed="${m === now}"><b>${m}</b> ${w().min}</button>`).join('')}</div><p class="hint">${w().alertNote}</p>` +
    (now ? `<button class="danger" data-do="unalert" data-id="${stopId}">${w().alertCancel}</button>` : ''));
}
function groupSheet(id) {
  const { groups } = store.favorites, g = groups.find(x => x.id === id), next = groups.find(x => x.id !== id);
  openSheet(groupName(g), addField('rename', id, groupName(g), w().save) +
    (next ? `<button class="danger" data-do="delgroup" data-id="${esc(id)}">${w().deleteGroup}</button><p class="hint">${esc(w().deleteGroupNote(groupName(next)))}</p>` : ''));
}

let toastTimer;
function toast(text) {
  $('#toast').textContent = text; $('#toast').classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 2500);
}

function saveFavorites(f, message) { store.save('favorites', f); sheet.close(); refreshActions(); if (message) toast(message); }
/** Redraws every star and bell on the page after one of them changed. */
function refreshActions() {
  if (location.hash === '' || location.hash.startsWith('#/fav')) return render();
  document.querySelectorAll('#view [data-do=star]').forEach(b => { b.outerHTML = starButton(idOf(b.dataset.id), b.dataset.name); });
  document.querySelectorAll('#view [data-do=bell]').forEach(b => { b.outerHTML = bellButton(idOf(b.dataset.id), b.dataset.name); });
}

// ---------- alerts

let audio, wakeLock;
function chime() {
  if (!audio || audio.state !== 'running') return;
  [0, .22, .44, 1.1, 1.32, 1.54].forEach((t, i) => {
    const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + t;
    o.frequency.value = [784, 988, 1175][i % 3];
    g.gain.setValueAtTime(.0001, at); g.gain.exponentialRampToValueAtTime(.35, at + .02); g.gain.exponentialRampToValueAtTime(.0001, at + .2);
    o.connect(g).connect(audio.destination); o.start(at); o.stop(at + .21);
  });
}
/** A locked phone stops the page, so hold the screen on while an alert is waiting. */
async function holdScreen() {
  try {
    if (store.alerts.length && !document.hidden && !wakeLock) {
      wakeLock = await navigator.wakeLock?.request('screen');
      wakeLock?.addEventListener('release', () => { wakeLock = null; });
    } else if (!store.alerts.length) await wakeLock?.release();
  } catch { wakeLock = null; }
}
document.addEventListener('visibilitychange', holdScreen);

function setAlerts(alerts) { store.save('alerts', alerts); showAlertBar(); refreshActions(); holdScreen(); }
function showAlertBar() {
  $('#alertbar').innerHTML = store.alerts.map(a => `<div>${I.bell(true)}<span>${esc(w().alertBar(pick(a.route, a.routeEn), pick(a.stop, a.stopEn), a.minutes))}</span><button data-do="unalert" data-id="${a.stopId}">${w().alertCancel}</button></div>`).join('');
}
function checkAlerts() {
  const now = Date.now(), kept = L.currentAlerts(store.alerts, now), due = L.dueAlerts(kept, live.secondsAt, now);
  if (!due.length && kept.length === store.alerts.length) return;
  for (const a of due) {
    const text = w().alertNow(pick(a.route, a.routeEn), pick(a.stop, a.stopEn));
    $('#ring').insertAdjacentHTML('beforeend', `<div>${badge(a.route, a.routeEn)}<p><strong>${esc(w().alertNow('', pick(a.stop, a.stopEn)).trim())}</strong>${etaHtml(a.stopId)}</p><button class="secondary" data-do="gotit">${w().gotIt}</button></div>`);
    navigator.vibrate?.([300, 150, 300, 150, 300]);
    try { if (window.Notification?.permission === 'granted') new Notification(text); } catch { /* phones only allow the on-screen alert */ }
  }
  if (due.length) chime();
  setAlerts(kept.filter(a => !due.includes(a)));
}

// ---------- live updates

function showHealth() {
  const h = live.health(), bar = $('#health');
  const idle = !h.waiting && !h.failed.length && !Number.isFinite(h.updatedAt);
  bar.className = h.failed.length ? 'bad' : idle ? 'none' : '';
  const text = h.failed.length ? w().feedDown(h.failed.map(c => w()[c]).join(en() ? ' and ' : '、'))
    : h.waiting ? w().updating : idle ? '' : w().updated(Math.max(0, Math.round((Date.now() - h.updatedAt) / 1000)));
  if (!bar.firstChild) bar.innerHTML = `<span></span><button class="icon" data-do="refresh">${I.refresh}</button>`;
  bar.firstChild.textContent = text;
  bar.lastChild.setAttribute('aria-label', w().refresh);
  bar.lastChild.classList.toggle('busy', h.busy);
}
function onLive() {
  screen.update?.();
  document.querySelectorAll('[data-eta]').forEach(el => setHtml(el, etaHtml(+el.dataset.eta)));
  document.querySelectorAll('[data-bike]').forEach(el => setHtml(el, countsHtml(el.dataset.bike)));
  showHealth();
  checkAlerts();
}
setInterval(showHealth, 1000);
setInterval(onLive, 15e3); // so minutes disappear once the data goes stale, even with no new download

// ---------- navigation

const screens = { fav: favoritesScreen, near: nearbyScreen, search: searchScreen, train: trains.trainScreen, route: routeScreen, stop: stopScreen, run: trains.runScreen };
let depth = 0, tab = 'fav'; // depth: how many screens back is still this app

function render() {
  screen.leave?.();
  screen = {};
  const [name, ...args] = location.hash.slice(2).split('/').map(decodeURIComponent);
  const at = screens[name] ? name : 'fav';
  const before = tab;
  if (['fav', 'near', 'search', 'train'].includes(at)) tab = at;
  else if (at === 'run') tab = 'train';
  if (before === 'train' && tab !== 'train') trains.leave();
  document.documentElement.lang = en() ? 'en' : 'zh-Hant';
  document.body.dataset.screen = at;
  $('#tabs').innerHTML = [['fav', I.star(tab === 'fav')], ['near', I.near], ['search', I.search], ['train', I.train]]
    .map(([t, i]) => `<a href="#/${t}" ${t === tab ? 'aria-current="page"' : ''}>${i}<span>${w()[t]}</span></a>`).join('');
  $('#view').scrollTop = 0;
  screen = screens[at](args) || {};
  showAlertBar();
  onLive();
}

addEventListener('hashchange', () => {
  if (history.state?.depth === undefined) history.replaceState({ depth: depth + 1 }, '');
  depth = history.state.depth;
  render();
});

const act = {
  back() { if (depth > 0) history.back(); else location.hash = `#/${tab}`; },
  lang() { store.save('lang', en() ? 'zh' : 'en'); render(); },
  dir(d) { history.replaceState({ depth }, '', link.route(location.hash.split('/')[2], d.id)); render(); },
  mode(d) { history.replaceState({ depth }, '', d.id === 'bike' ? '#/near/bike' : '#/near'); render(); },
  retrybikes() { bikesFailed = false; screen.moved?.(); },
  ...trains.act,
  refresh: () => live.refresh(),
  reload: () => start(),
  locate: () => locate(true),
  key: d => screen.key(d.key), del: () => screen.del(), clear: () => screen.clear(), abc: () => screen.abc(),
  star: d => starSheet(idOf(d.id)), bell: d => bellSheet(+d.id), group: d => groupSheet(d.id),
  closesheet: () => sheet.close(),
  savein(d) {
    const g = store.favorites.groups.find(x => x.id === d.group);
    saveFavorites(L.putFavorite(store.favorites, snapshot(idOf(d.id)), d.group), w().saved(groupName(g)));
  },
  unsave: d => saveFavorites(L.removeFavorite(store.favorites, idOf(d.id)), w().removed),
  delgroup: d => saveFavorites(L.deleteGroup(store.favorites, d.id)),
  setalert(d) {
    const id = +d.id, minutes = +d.min;
    audio ||= window.AudioContext && new AudioContext(); audio?.resume(); // sound needs a tap to be allowed
    if (window.Notification?.permission === 'default') Notification.requestPermission().catch(() => {});
    sheet.close();
    setAlerts([...store.alerts.filter(a => a.stopId !== id), { ...snapshot(id), minutes, setAt: Date.now() }]);
    checkAlerts();
  },
  unalert(d) { sheet.close(); setAlerts(store.alerts.filter(a => a.stopId !== +d.id)); toast(w().alertCancelled); },
  gotit: (d, el) => el.parentElement.remove(),
};
document.addEventListener('click', e => {
  if (e.target === sheet) return sheet.close();
  const el = e.target.closest('[data-do]');
  if (el) act[el.dataset.do](el.dataset, el);
});
document.addEventListener('submit', e => {
  e.preventDefault();
  const { form, id } = e.target.dataset, name = new FormData(e.target).get('name');
  if (!name.trim()) return;
  if (form === 'rename') return saveFavorites(L.renameGroup(store.favorites, id, name));
  const groupId = `g${Date.now()}`;
  saveFavorites(L.putFavorite(L.addGroup(store.favorites, name, groupId), snapshot(idOf(id)), groupId), w().saved(name.trim()));
});

async function start() {
  depth = history.state?.depth ?? 0;
  if (!('DecompressionStream' in window) || !AbortSignal.timeout) { head({ title: w().app }); $('#view').innerHTML = note(w().oldBrowser); return; }
  networkFailed = false;
  render();
  try {
    await loadNetwork(ready => {
      const first = !idx;
      idx = ready;
      const items = store.favorites.items.map(i => L.resolveFavorite(idx, i));
      if (items.some((x, i) => x !== store.favorites.items[i])) store.save('favorites', { ...store.favorites, items });
      if (first) render(); // a later daily update is picked up on the next screen change
    });
  } catch { networkFailed = true; render(); }
}
start();
