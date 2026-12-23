// Small pieces every screen uses.
import { words } from './i18n.js';
import { store } from './store.js';

export const $ = s => document.querySelector(s);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const w = () => words[store.lang];
export const en = () => store.lang === 'en';
export const pick = (zh, english) => (en() ? english || zh : zh);
/** Leaves the page alone when nothing changed, so focus and scrolling survive live updates. */
const shown = new WeakMap();
export const setHtml = (el, html) => { if (el && shown.get(el) !== html) { el.innerHTML = html; shown.set(el, html); } };

const icon = (d, extra = '') => `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" ${extra}>${d}</svg>`;
const stroke = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
export const I = {
  star: on => icon('<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z"/>', on ? 'fill="currentColor"' : stroke),
  bell: on => icon('<path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 1.5h-15z"/><path d="M10 21h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>', on ? 'fill="currentColor"' : stroke),
  back: icon('<path d="M15 5l-7 7 7 7"/>', stroke),
  near: icon('<path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.3"/>', stroke),
  search: icon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>', stroke),
  train: icon('<rect x="6" y="3" width="12" height="14" rx="3"/><path d="M6 10h12M9 14h.01M15 14h.01M9 17l-2.5 4M15 17l2.5 4"/>', stroke),
  swap: icon('<path d="M8 4v15m0 0-4-4m4 4 4-4M16 20V5m0 0-4 4m4-4 4 4"/>', stroke),
  refresh: icon('<path d="M20 11a8 8 0 1 0-1.5 6"/><path d="M20 5v6h-6"/>', stroke),
  erase: icon('<path d="M9 5h11v14H9l-6-7z"/><path d="m12 9.5 5 5m0-5-5 5"/>', stroke),
  more: icon('<circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/>', 'fill="currentColor"'),
  bus: '<svg viewBox="0 0 24 30" width="24" height="30" aria-hidden="true"><rect x="2" y="1" width="20" height="26" rx="4" fill="#FFC60A" stroke="#1E2328" stroke-width="1.5"/><rect x="5" y="18" width="14" height="6" rx="1.5" fill="#1E2328"/><path d="M6 5h12" stroke="#1E2328" stroke-width="1.5"/></svg>',
  railcar: '<svg viewBox="0 0 24 30" width="24" height="30" aria-hidden="true"><path d="M3 1h18v20c0 5-4 8-9 8s-9-3-9-8z" fill="#FFC60A" stroke="#1E2328" stroke-width="1.5"/><path d="M6 19h12v2c0 3-3 5-6 5s-6-2-6-5z" fill="#1E2328"/><path d="M7 5h10M7 9h10" stroke="#1E2328" stroke-width="1.5"/></svg>',
};

const LINE = { 紅: 'red', 藍: 'blue', 綠: 'green', 棕: 'brown', 橘: 'orange' };
export const lineColour = name => LINE[name[0]] || '';
export function badge(zh, english, colour = lineColour(zh)) {
  const text = pick(zh, english), size = text.length > 9 ? 'long' : text.length > 4 ? 'mid' : '';
  return `<span class="badge ${colour} ${size}">${esc(text)}</span>`;
}

export const note = (title, body = '', button = '') => `<div class="note"><h2>${esc(title)}</h2>${body ? `<p>${esc(body)}</p>` : ''}${button}</div>`;

export function head({ title, back = false, extra = '' }) {
  $('#head').innerHTML = `<div class="bar">${back ? `<button class="icon" data-do="back" aria-label="${w().back}">${I.back}</button>` : ''}
    <h1>${title}</h1>${back ? '' : `<button class="lang" data-do="lang" aria-label="${w().otherLangLabel}">${w().otherLang}</button>`}</div>${extra}`;
}
/** Two choices joined to the header. The chosen one is part of the page below it. */
export const switcher = (action, choices) => `<div class="dirs">${choices.map(c =>
  `<button data-do="${action}" data-id="${esc(c.id)}" aria-pressed="${c.on}">${esc(c.label)}</button>`).join('')}</div>`;
