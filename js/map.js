// Leaflet with the government's Taiwan base map. Loaded only when Nearby opens.
const SRC = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
let loading;

function load() {
  return loading ||= new Promise((resolve, reject) => {
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `${SRC}.css`, integrity: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=', crossOrigin: '' });
    const js = Object.assign(document.createElement('script'), { src: `${SRC}.js`, integrity: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=', crossOrigin: '' });
    js.onload = () => resolve(window.L);
    js.onerror = () => { loading = null; js.remove(); reject(new Error('map library')); };
    document.head.append(css, js);
  });
}

/** onMoved is called with the new centre only when the person moves the map. */
export async function createMap(box, start, onMoved) {
  const L = await load();
  if (!box.isConnected) return { alive: () => false };
  const map = L.map(box, { zoomControl: false }).setView([start.lat, start.lon], 16);
  L.tileLayer('https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}', { maxZoom: 19, minZoom: 10, attribution: '© 內政部國土測繪中心' }).addTo(map);
  if (matchMedia('(pointer: fine)').matches) L.control.zoom({ position: 'topright' }).addTo(map);
  const stops = L.layerGroup().addTo(map);
  const centre = L.circleMarker(map.getCenter(), { radius: 5, color: '#1E2328', weight: 2, fillOpacity: 0, interactive: false }).addTo(map);
  let me = null, byCode = false;
  map.on('move', () => centre.setLatLng(map.getCenter()));
  map.on('moveend', () => {
    if (byCode) { byCode = false; return; }
    const c = map.getCenter();
    onMoved({ lat: c.lat, lon: c.lng });
  });
  return {
    alive: () => box.isConnected,
    setStops(list) {
      stops.clearLayers();
      for (const s of list) {
        const mark = s.text === undefined
          ? L.circleMarker([s.lat, s.lon], { radius: 9, color: '#1E2328', weight: 2, fillColor: '#FFC60A', fillOpacity: 1 })
          : L.marker([s.lat, s.lon], { icon: L.divIcon({ className: `pin ${s.empty ? 'empty' : ''}`, html: `<b>${s.text}</b>`, iconSize: [32, 32] }), alt: s.label });
        mark.bindTooltip(s.label, { direction: 'top', offset: [0, s.text === undefined ? -8 : -16] }).on('click', s.pick).addTo(stops);
      }
    },
    setHere(p) {
      me?.remove();
      me = L.circleMarker([p.lat, p.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#0070BD', fillOpacity: 1, interactive: false }).addTo(map);
    },
    moveTo(p) { byCode = true; map.setView([p.lat, p.lon], map.getZoom(), { animate: false }); byCode = false; },
    destroy: () => map.remove(),
  };
}
