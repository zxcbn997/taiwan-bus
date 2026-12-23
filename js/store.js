// What stays on this device: favorites, alerts, language and the last train search. Nothing here is sent anywhere.
import { emptyFavorites } from './logic.js';

const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage blocked: keep going in memory */ } };

export const store = {
  favorites: read('favorites', emptyFavorites()),
  alerts: read('alerts', []),
  lang: read('lang', 'zh'),
  line: read('line', 'tra'), // last railway looked at
  trips: read('trips', {}),  // last search on each railway
  save(key, value) { this[key] = value; write(key, value); },
};
