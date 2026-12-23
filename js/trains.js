// Taiwan Railway (tra) and High Speed Rail (hsr): pick two stations and a day, see the trains, follow one along its stops.
import * as L from './logic.js';
import { loadStations, createTimetables } from './feeds.js';
import { store } from './store.js';
import { $, esc, w, en, pick, setHtml, I, badge, note, head, switcher } from './ui.js';

const LINES = ['tra', 'hsr'];
const LOCAL = new Set(['5', '6', '7', '10']); // no seat reservation; shown in grey so reserved trains stand out
const TAIPEI = '1000'; // on both railways

export function createTrains({ live, watch, onChange, starButton, openSheet, closeSheet, render, here }) {
  const tables = createTimetables(onChange);
  const lists = Object.fromEntries(LINES.map(l => [l, { stations: null, failed: false, loading: false }]));
  let chosenDate = null, showEarlier = false; // null: today

  const today = () => L.railwayDay(Date.now());
  const lineOf = text => (LINES.includes(text) ? text : 'tra');
  const station = (line, id) => lists[line].stations?.find(s => s.id === id);
  const link = i => `#/train/${lineOf(i.line)}/${i.from}${i.to ? `/${i.to}` : ''}`;
  const lineBadge = i => badge(w().lineShort[lineOf(i.line)], '', i.line === 'hsr' ? 'hsr' : 'plain');
  const delayOf = (line, no) => (line === 'tra' ? live.delayOf(no) : undefined);
  const lateness = (line, no) => {
    const d = delayOf(line, no);
    return d === undefined ? '' : `<span class="${d > 0 ? 'late' : 'ontime'}">${d > 0 ? w().late(d) : w().onTime}</span>`;
  };
  /** High Speed Rail's word on the whole line; blank until it has been heard from. */
  function serviceNote(line) {
    const notices = line === 'hsr' ? live.hsrNotices() : undefined;
    if (!notices) return '';
    return notices.length ? notices.map(n => `<p class="service bad">${esc(n)}</p>`).join('') : `<p class="service">${w().hsrNormal}</p>`;
  }

  /** Shows progress or failure until this railway's station list is here. */
  function needsStations(line) {
    const l = lists[line];
    if (l.stations) return false;
    if (!l.loading && !l.failed) {
      l.loading = true;
      loadStations(line, list => { const first = !l.stations; l.stations = list; if (first) render(); })
        .catch(() => { l.failed = true; render(); }).finally(() => { l.loading = false; });
    }
    $('#view').innerHTML = l.failed ? note(w().trainsDown, '', `<button class="primary" data-do="retrytrains">${w().retry}</button>`) : note(w().loadingTrains);
    return true;
  }

  // ---------- the trains between two stations

  function go(line, trip) {
    store.save('line', line);
    if (trip) store.save('trips', { ...store.trips, [line]: trip });
    showEarlier = false;
    history.replaceState(history.state, '', trip ? link({ line, ...trip }) : `#/train/${line}`);
    render();
  }

  /** Train numbers repeat every day, so a delay only belongs to a train on today's list. */
  function trainRow(line, t, date, trip, isToday) {
    const length = w().duration(Math.floor((t.arrive - t.depart) / 60), (t.arrive - t.depart) % 60);
    const mark = line === 'hsr' ? badge(t.no, '', 'hsr') : badge(w().trainTypes[t.type] || w().tra, '', LOCAL.has(t.type) ? 'plain' : '');
    const bound = line === 'hsr' ? w().to(pick(t.end, t.endEn)) : w().trainFor(t.no, pick(t.end, t.endEn));
    return `<li class="row"><span class="when"><b class="clock">${L.railClock(t.depart)}</b>${isToday ? lateness(line, t.no) : ''}</span>
      <a class="what" href="#/run/${line}/${t.no}/${date}/${trip.from}/${trip.to}">${mark}<span class="text"><strong>${esc(w().arrives(L.railClock(t.arrive)))}</strong><span>${esc(length)}</span><span>${esc(bound)}</span></span></a></li>`;
  }

  function trainScreen([lineArg = store.line, fromArg, toArg]) {
    const line = lineOf(lineArg);
    head({ title: w().train, extra: switcher('line', LINES.map(l => ({ id: l, label: w()[l], on: l === line }))) });
    if (needsStations(line)) { watch({}); return {}; }
    const last = fromArg ? { from: fromArg, to: toArg } : store.trips[line] || {};
    const from = station(line, last.from) || station(line, TAIPEI), to = station(line, last.to);
    const trip = { from: from.id, to: to?.id ?? null };
    store.save('line', line); store.save('trips', { ...store.trips, [line]: trip });
    const day = today();
    if (chosenDate && chosenDate <= day.date) chosenDate = null;
    const date = chosenDate || day.date, isToday = !chosenDate;
    watch({ [line]: isToday && !!to });
    const end = (which, label, s) => `<button class="end" data-do="station" data-id="${which}"><span>${label}</span><strong>${esc(s ? pick(s.name, s.nameEn) : w().chooseStation)}</strong></button>`;
    $('#view').innerHTML = `<div class="trip"><div class="ends">${end('from', w().depart, from)}${end('to', w().arrive, to)}<button class="swap" data-do="swap" aria-label="${w().swap}" ${to ? '' : 'disabled'}>${I.swap}</button></div>
      <div class="day"><label><span>${w().date}</span><input id="date" type="date" value="${date}" min="${day.date}"></label>${to ? starButton(L.tripId(line, trip.from, trip.to), `${w()[line]} ${w().trip(pick(from.name, from.nameEn), pick(to.name, to.nameEn))}`) : ''}</div></div><div id="trains"></div>`;
    $('#date').addEventListener('change', e => { chosenDate = e.target.value || null; render(); });

    const update = () => {
      if (!to) return setHtml($('#trains'), note(w().chooseTo));
      const t = tables.between(line, trip.from, trip.to, date);
      if (!t.data) return setHtml($('#trains'), note(t.loading ? w().loadingTrains : w().trainsDown));
      if (!t.data.length) return setHtml($('#trains'), note(w().noTrains));
      const coming = isToday ? L.stillToCome(t.data, today().minutes, no => delayOf(line, no)) : t.data, gone = t.data.length - coming.length;
      const list = showEarlier ? t.data : coming;
      setHtml($('#trains'), `${isToday ? serviceNote(line) : ''}${gone && !showEarlier ? `<button class="textbtn earlier" data-do="earlier">${w().earlier(gone)}</button>` : ''}
        ${list.length ? `<ul class="list">${list.map(x => trainRow(line, x, date, trip, isToday)).join('')}</ul>` : note(w().noMoreToday)}`);
    };
    update();
    return { update };
  }

  function stationSheet(which) {
    const { line } = store, other = store.trips[line][which === 'from' ? 'to' : 'from'];
    const choices = lists[line].stations.filter(s => s.id !== other);
    const near = here() ? L.nearest(choices, here().lat, here().lon, 30e3).slice(0, 3) : [];
    const button = s => `<button class="chip" data-do="setstation" data-id="${which}" data-station="${s.id}">${esc(pick(s.name, s.nameEn))}</button>`;
    const chips = list => `<div class="chips">${list.map(button).join('')}</div>`;
    const group = (title, list) => (list.length ? `<h3>${esc(title)}</h3>${chips(list)}` : '');
    const title = which === 'from' ? w().pickFrom : w().pickTo;
    if (line === 'hsr') return openSheet(title, `<div class="few">${chips(choices)}</div>`); // twelve stations need no search
    const counties = [...new Set(choices.map(s => s.county))];
    openSheet(title, `<input class="find" id="findstation" autocomplete="off" placeholder="${w().findStation}" aria-label="${w().findStation}"><div id="stationlist"></div>`);
    const show = () => {
      const q = $('#findstation').value.trim(), hits = q && L.findStations(choices, q);
      $('#stationlist').innerHTML = q ? (hits.length ? chips(hits) : `<p class="hint">${esc(w().noStation(q))}</p>`)
        : group(w().nearest, near) + counties.map(c => group(en() ? w().counties[c] || c : c, choices.filter(s => s.county === c))).join('');
    };
    $('#findstation').addEventListener('input', show);
    show();
  }

  // ---------- one train

  function runScreen([lineArg, no, date, from, to]) {
    const line = lineOf(lineArg), isToday = date === today().date;
    head({ title: `${esc(w().lineShort[line])} ${esc(no)}`, back: true });
    watch({ [line]: isToday });
    $('#view').innerHTML = '<div id="run"></div>';
    let scrolled = false;
    const update = () => {
      const t = tables.run(line, no, date);
      if (!t.data) return setHtml($('#run'), note(t.loading ? w().loadingTrains : w().trainsDown));
      const { stops, type } = t.data;
      if (!stops.length) return setHtml($('#run'), note(w().noTrains));
      const delay = isToday ? delayOf(line, no) : undefined, now = today().minutes;
      // Without a report from the railway the train's position would be a guess, so leave it off.
      const place = delay === undefined ? null : L.trainPlace(stops, now, delay), last = stops[stops.length - 1];
      head({ title: `${esc(w().trainTypes[type] || w().lineShort[line])} ${esc(no)}`, back: true });
      setHtml($('#run'), `<p class="hours">${esc(w().trip(pick(stops[0].name, stops[0].nameEn), pick(last.name, last.nameEn)))} ${isToday ? lateness(line, no) : ''}</p>${isToday ? serviceNote(line) : ''}
        <ol class="list route">${stops.map((s, i) => {
          const past = isToday && s.depart + (delay || 0) < now, time = L.stopTime(stops, i, to);
          return `<li class="row ${s.id === from || s.id === to ? 'target' : ''} ${past ? 'past' : ''}"><span class="when"><b class="clock">${L.railClock(time)}</b>${delay > 0 && !past ? `<span class="late">${w().expected(L.railClock(time + delay))}</span>` : ''}</span>
            <span class="road rail">${place?.index === i ? `<span class="bus ${place.atStop ? '' : 'left'}">${I.railcar}</span>` : ''}</span><span class="what"><span class="text"><strong>${esc(pick(s.name, s.nameEn))}</strong></span></span></li>`;
        }).join('')}</ol>`);
      if (!scrolled) { scrolled = true; $('#run .target')?.scrollIntoView({ block: 'center' }); }
    };
    update();
    return { update };
  }

  // ---------- a saved trip on the favorites screen

  /** The next train for a saved trip, as the two halves of its row. */
  function nextTrain(item) {
    const line = lineOf(item.line), day = today(), t = tables.between(line, item.from, item.to, day.date);
    const trouble = (line === 'hsr' && live.hsrNotices()) || [];
    const trip = `<strong>${esc(w().trip(pick(item.fromName, item.fromNameEn), pick(item.toName, item.toNameEn)))}</strong>${trouble.map(n => `<span class="late">${esc(n)}</span>`).join('')}`;
    if (!t.data) return { when: `<span class="eta quiet">${t.loading ? w().loading : w().unknown}</span>`, text: trip };
    const next = L.stillToCome(t.data, day.minutes, no => delayOf(line, no))[0];
    if (!next) return { when: `<span class="eta quiet">${w().noMoreShort}</span>`, text: trip };
    return {
      when: `<b class="clock">${L.railClock(next.depart)}</b>${lateness(line, next.no)}`,
      text: `${trip}<span>${esc(w().nextTrain(w().trainTypes[next.type] || '', next.no, L.railClock(next.arrive)))}</span>`,
    };
  }

  function snapshot(id) {
    const { line, ...ends } = L.readTrip(id), from = station(line, ends.from), to = station(line, ends.to);
    return from && to && { kind: 'train', line, stopId: id, from: from.id, to: to.id, fromName: from.name, fromNameEn: from.nameEn, toName: to.name, toNameEn: to.nameEn };
  }

  return {
    trainScreen, runScreen, nextTrain, snapshot, link, lineBadge,
    /** Going to another tab starts the next look at trains from today. */
    leave() { chosenDate = null; showEarlier = false; },
    act: {
      line: d => go(d.id),
      station: d => stationSheet(d.id),
      setstation(d) { closeSheet(); go(store.line, { ...store.trips[store.line], [d.id]: d.station }); },
      swap() { const { from, to } = store.trips[store.line]; go(store.line, { from: to, to: from }); },
      earlier() { showEarlier = true; onChange(); },
      retrytrains() { for (const l of LINES) lists[l].failed = false; render(); },
    },
  };
}
