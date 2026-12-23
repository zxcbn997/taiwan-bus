import * as L from './logic.js';
import { CITIES, loadNetwork, createLive } from './feeds.js';
import { words, keyNames } from './i18n.js';
import { store } from './store.js';
import { createMap } from './map.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const MAIN_STATION = { lat: 25.0478, lon: 121.5171 };
const RADIUS = 500, MAX_NEARBY = 40, ALERT_MINUTES = [3, 5, 10, 15];

let idx = null, networkFailed = false;
let here = null, locating = false, noLocation = false; // the person's position: memory only
let centre = null, map = null, query = '', typing = false;
let screen = { update() {} };

const w = () => words[store.lang];
const en = () => store.lang === 'en';
const pick = (zh, english) => (en() ? english || zh : zh);

const live = createLive({ onChange: onLive, keepRunningHidden: () => store.alerts.length > 0 });

// ---------- icons

const icon = (d, extra = '') => `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" ${extra}>${d}</svg>`;
const stroke = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const I = {
  star: on => icon('<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.700l5.9-.8z"/>', on ? 'fill="currentColor"' : stroke),
  bell: on => icon('<path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 1.500h-15z"/><path d="M10 21h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>', on ? 'fill="currentColor"' : stroke),
  back: icon('<path d="M15 5l-7 7 7 7"/>', stroke),
  near: icon('<path d="M12 21s7-6.2 7-11.500A7 7 0 0 0 5 9.500C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.3"/>', stroke),
  search: icon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>', stroke),
  refresh: icon('<path d="M20 11a8 8 0 1 0-1.5 6"/><path d="M20 5v6h-6"/>', stroke),
  erase: icon('<path d="M9 5h11v14H9l-6-7z"/><path d="m12 9.5 5 5m0-5-5 5"/>', stroke),
  more: icon('<circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/>', 'fill="currentColor"'),
  bus: '<svg viewBox="0 0 24 30" width="24" height="30" aria-hidden="true"><rect x="2" y="1" width="20" height="26" rx="4" fill="#FFC60A" stroke="#1E2328" stroke-width="1.5"/><rect x="5" y="18" width="14" height="6" rx="1.5" fill="#1E2328"/><path d="M6 5h12" stroke="#1E2328" stroke-width="1.5"/></svg>',
};

// ---------- shared pieces

const cityOf = r => r.city;
const routeName = r => pick(r.name, r.nameEn);
const stopName = s => pick(s.name, s.nameEn);
const LINE = { 紅: 'red', 藍: 'blue', 綠: 'green', 棕: 'brown', 橘: 'orange' };
const badge = (zh, english) => {
  const text = pick(zh, english), size = text.length > 9 ? 'long' : text.length > 4 ? 'mid' : '';
  return `<span class="badge ${LINE[zh[0]] || ''} ${size}">${esc(text)}</span>`;
};

function etaHtml(stopId) {
  const s = L.arrivalStatus(live.secondsAt(stopId));
  if (s.kind === 'minutes') return `<span class="eta"><b>${s.minutes}</b> ${w().min}</span>`;
  if (s.kind === 'unknown') return `<span class="eta quiet">${live.health().waiting ? w().loading : w().unknown}</span>`;
  const urgent = s.kind === 'arriving' || s.kind === 'soon';
  return `<span class="eta ${urgent ? s.kind : 'quiet'}">${w()[s.kind]}</span>`;
}
const eta = stopId => `<span class="when" data-eta="${stopId}">${etaHtml(stopId)}</span>`;

const favOf = id => store.favorites.items.find(i => i.stopId === id);
const alertOf = id => store.alerts.find(a => a.stopId === id);
function actions(stopId, name) {
  const fav = !!favOf(stopId), al = !!alertOf(stopId);
  return `<button class="act ${fav ? 'on' : ''}" data-do="star" data-id="${stopId}" aria-label="${esc(fav ? w().savedStop(name) : w().saveStop(name))}">${I.star(fav)}</button>` +
    `<button class="act ${al ? 'on' : ''}" data-do="bell" data-id="${stopId}" aria-label="${esc(al ? w().alertOn(name) : w().alertStop(name))}">${I.bell(al)}</button>`;
}

const link = {
  route: (r, dir, stopId) => `#/route/${r}/${dir}${stopId ? '/' + stopId : ''}`,
  stop: g => `#/stop/${encodeURIComponent(g.name)}/${g.lat}/${g.lon}`,
};

const note = (title, body = '', button = '') => `<div class="note"><h2>${esc(title)}</h2>${body ? `<p>${esc(body)}</p>` : ''}${button}</div>`;

/** Everything a favorite or alert needs to show itself before the route data has loaded. */
function snapshot(stopId) {
  const saved = favOf(stopId) || alertOf(stopId), s = idx?.stops.get(stopId);
  if (!s) return saved;
  const r = idx.routes.get(s.route);
  return {
    stopId, routeId: r.id, city: r.city, dir: s.dir, route: r.name, routeEn: r.nameEn, stop: s.name, stopEn: s.nameEn,
    toward: L.toward(idx, r.id, s.dir, 'zh'), towardEn: L.toward(idx, r.id, s.dir, 'en'),
  };
}

function head({ title, back = false, extra = '' }) {
  $('#head').innerHTML = `<div class="bar">${back ? `<button class="icon" data-do="back" aria-label="${w().back}">${I.back}</button>` : ''}
    <h1>${title}</h1>${back ? '' : `<button class="lang" data-do="lang" aria-label="${w().otherLangLabel}">${w().otherLang}</button>`}</div>${extra}`;
}

function watch(cities, buses = false) {
  live.watch([...new Set([...cities, ...store.alerts.map(a => a.city)])], buses);
}

/** Shows progress or failure in place of a screen that needs the route data. */
function needsNetwork() {
  if (idx) return false;
  $('#view').innerHTML = networkFailed
    ? note(w().networkDown, '', `<button class="primary" data-do="reload">${w().retry}</button>`)
    : note(w().loadingNetwork);
  return true;
}

// ---------- favorites

const groupName = g => g.name ?? w()[g.id];

function favoritesScreen() {
  head({ title: w().app });
  const { groups, items } = store.favorites;
  watch(items.map(i => i.city));
  if (!items.length) {
    $('#view').innerHTML = note(w().favEmpty, w().favEmptyHow, `<a class="primary" href="#/search">${w().findRoute}</a>`);
    return {};
  }
  $('#view').innerHTML = groups.map(g => {
    const mine = items.filter(i => i.groupId === g.id);
    return `<section><div class="grouphead"><h2>${esc(groupName(g))}</h2><button class="act" data-do="group" data-id="${esc(g.id)}" aria-label="${esc(w().groupOptions(groupName(g)))}">${I.more}</button></div>
      ${mine.length ? `<ul class="list">${mine.map(i => `<li class="row">${eta(i.stopId)}
        <a class="what" href="${link.route(i.routeId, i.dir, i.stopId)}">${badge(i.route, i.routeEn)}<span class="text"><strong>${esc(pick(i.stop, i.stopEn))}</strong><span>${esc(w().to(pick(i.toward, i.towardEn)))}</span></span></a>
        ${actions(i.stopId, pick(i.stop, i.stopEn))}</li>`).join('')}</ul>` : `<p class="hint">${w().groupEmpty}</p>`}</section>`;
  }).join('');
  return {};
}

// ---------- nearby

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

function nearbyScreen() {
  head({ title: w().near });
  if (needsNetwork()) return {};
  watch(CITIES);
  $('#view').innerHTML = `<div class="near"><div class="mapbox"><div id="map"></div><button class="locate" data-do="locate" aria-label="${w().locate}">${I.near}</button></div><div class="nearlist"><div id="nearhead"></div><ul class="list" id="nearrows"></ul></div></div>`;
  if (!here && !noLocation) locate(!centre);
  let groups = [];

  const soonest = g => g.stopIds.map(id => ({ id, s: live.secondsAt(id) })).sort((a, b) => L.byArrival(a.s, b.s))[0].id;
  const detail = g => {
    const id = soonest(g), s = idx.stops.get(id), r = idx.routes.get(s.route);
    const routes = new Set(g.stopIds.map(x => idx.stops.get(x).route)).size;
    const next = live.secondsAt(id) >= 0 ? `${routeName(r)} ${w().to(L.toward(idx, r.id, s.dir, store.lang))}` : '';
    return { id, html: `<strong>${esc(stopName(g))}</strong><span>${esc(next || w().andMore(routes))}</span>` };
  };
  const moved = () => {
    const c = centre || MAIN_STATION;
    groups = L.nearby(idx, c.lat, c.lon, RADIUS).slice(0, MAX_NEARBY);
    const atMe = here && L.distance(c.lat, c.lon, here.lat, here.lon) < 60;
    const problem = locating ? w().locating : noLocation ? w().noLocation : '';
    $('#nearhead').innerHTML = `<h2>${atMe ? w().nearYou : centre ? w().nearCentre : w().nearMain}</h2>${problem ? `<p class="hint">${problem}</p>` : ''}${groups.length ? '' : `<p class="hint">${w().nearNone}</p>`}`;
    $('#nearrows').innerHTML = groups.map((g, i) => {
      const d = detail(g);
      return `<li class="row" data-i="${i}">${eta(d.id)}<a class="what" href="${link.stop(g)}"><span class="text">${d.html}</span><span class="far">${w().metres(Math.round(g.metres / 10) * 10)}</span></a></li>`;
    }).join('');
    map?.setStops(groups.map(g => ({ ...g, label: stopName(g), href: link.stop(g) })));
  };
  moved();
  createMap($('#map'), centre || MAIN_STATION, c => { centre = c; moved(); }).then(m => {
    if (!m.alive()) return;
    map = m;
    if (here) m.setHere(here);
    if (centre) m.moveTo(centre);
    moved();
  }).catch(() => { const box = $('#map'); if (box) box.innerHTML = `<p class="hint">${w().mapDown}</p>`; });

  return {
    moved,
    update() {
      for (const row of document.querySelectorAll('#nearrows .row')) {
        const d = detail(groups[row.dataset.i]);
        row.querySelector('.when').dataset.eta = d.id;
        row.querySelector('.text').innerHTML = d.html;
      }
    },
    leave() { map?.destroy(); map = null; },
  };
}

// ---------- one stop, every bus

function stopScreen([name, lat, lon]) {
  if (needsNetwork()) { head({ title: esc(name), back: true }); return {}; }
  const group = L.nearby(idx, +lat, +lon, 300).find(g => g.name === name);
  head({ title: esc(group ? stopName(group) : name), back: true });
  const stops = group ? group.stopIds.map(id => idx.stops.get(id)) : [];
  watch(stops.map(s => cityOf(idx.routes.get(s.route))));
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
  watch([]);
  const routes = [...idx.routes.values()];
  $('#view').innerHTML = `<div class="search"><div id="results"></div><div class="dock">
    <div class="field"><input id="q" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" inputmode="${typing ? 'text' : 'none'}" placeholder="${w().searchHint}" aria-label="${w().searchHint}" value="${esc(query)}"><button class="textbtn" data-do="clear">${w().clear}</button></div>
    <div class="pad">${PAD.flat().map(k => k === 'abc' ? `<button class="key word" data-do="abc">${typing ? w().keypad : w().keyboard}</button>`
      : k === 'del' ? `<button class="key" data-do="del" aria-label="${w().erase}">${I.erase}</button>`
      : `<button class="key ${PREFIX.includes(k) ? 'word' : ''} ${LINE[k] || ''}" data-do="key" data-key="${k}">${en() ? keyNames[k] || k : k}</button>`).join('')}</div></div></div>`;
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
    extra: `<div class="dirs">${dirs.map(d => `<button data-do="dir" data-id="${d}" aria-pressed="${d === dir}">${esc(w().to(L.toward(idx, routeId, d, store.lang)))}</button>`).join('')}</div>`,
  });
  watch([r.city], true);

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
const about = i => `<p class="about">${badge(i.route, i.routeEn)} <span>${esc(w().to(pick(i.toward, i.towardEn)))}<br>${esc(pick(i.stop, i.stopEn))}</span></p>`;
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
function refreshActions() {
  if (location.hash === '' || location.hash.startsWith('#/fav')) return render();
  document.querySelectorAll('.row').forEach(row => {
    const star = row.querySelector('[data-do=star]');
    if (!star) return;
    const id = +star.dataset.id, name = stopName(idx.stops.get(id));
    row.querySelectorAll('.act').forEach(b => b.remove());
    row.insertAdjacentHTML('beforeend', actions(id, name));
  });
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
  document.querySelectorAll('[data-eta]').forEach(el => {
    const html = etaHtml(+el.dataset.eta);
    if (el.innerHTML !== html) el.innerHTML = html;
  });
  showHealth();
  checkAlerts();
}
setInterval(showHealth, 1000);
setInterval(onLive, 15e3); // so minutes disappear once the data goes stale, even with no new download

// ---------- navigation

const screens = { fav: favoritesScreen, near: nearbyScreen, search: searchScreen, route: routeScreen, stop: stopScreen };
let depth = 0, tab = 'fav'; // depth: how many screens back is still this app

function render() {
  screen.leave?.();
  screen = {};
  const [name, ...args] = location.hash.slice(2).split('/').map(decodeURIComponent);
  const at = screens[name] ? name : 'fav';
  if (['fav', 'near', 'search'].includes(at)) tab = at;
  document.documentElement.lang = en() ? 'en' : 'zh-Hant';
  document.body.dataset.screen = at;
  $('#tabs').innerHTML = [['fav', I.star(tab === 'fav')], ['near', I.near], ['search', I.search]]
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
  refresh: () => live.refresh(),
  reload: () => start(),
  locate: () => locate(true),
  key: d => screen.key(d.key), del: () => screen.del(), clear: () => screen.clear(), abc: () => screen.abc(),
  star: d => starSheet(+d.id), bell: d => bellSheet(+d.id), group: d => groupSheet(d.id),
  closesheet: () => sheet.close(),
  savein(d) {
    const g = store.favorites.groups.find(x => x.id === d.group);
    saveFavorites(L.putFavorite(store.favorites, snapshot(+d.id), d.group), w().saved(groupName(g)));
  },
  unsave: d => saveFavorites(L.removeFavorite(store.favorites, +d.id), w().removed),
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
  saveFavorites(L.putFavorite(L.addGroup(store.favorites, name, groupId), snapshot(+id), groupId), w().saved(name.trim()));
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
