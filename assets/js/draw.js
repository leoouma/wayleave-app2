// Click-to-draw for measuring distances and areas and for selecting parcels.
const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function distance(a, b) {
  const h = Math.sin(rad(b[1] - a[1]) / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(rad(b[0] - a[0]) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export const pathLength = (pts) => pts.slice(1).reduce((s, p, i) => s + distance(pts[i], p), 0);
export function polygonArea(pts) {
  let sum = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    sum += rad(q[0] - p[0]) * (2 + Math.sin(rad(p[1])) + Math.sin(rad(q[1])));
  });
  return Math.abs((sum * R * R) / 2);
}
export function inPolygon([x, y], pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function createDraw(gis, { onChange }) {
  const { map } = gis;
  let mode = null;
  let done = false;
  let pts = [];
  let live = null;

  const minimum = () => (mode === 'distance' ? 2 : 3);
  const render = () => {
    const all = live && !done ? [...pts, live] : pts;
    const features = pts.map((p) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } }));
    if (mode && mode !== 'distance' && all.length > 2) features.unshift({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...all, all[0]]] } });
    else if (all.length > 1) features.unshift({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: all } });
    gis.setDraw({ type: 'FeatureCollection', features });
    onChange({ mode, done, points: pts, measured: all, canFinish: pts.length >= minimum() });
  };
  const api = {
    get active() { return mode !== null && !done; },
    start(next) {
      mode = next; done = false; pts = []; live = null;
      map.doubleClickZoom.disable();
      map.getCanvas().style.cursor = 'crosshair';
      render();
    },
    finish() { if (api.active && pts.length >= minimum()) { done = true; live = null; release(); render(); } },
    undo() { if (api.active) { pts.pop(); render(); } },
    cancel() { if (mode) { mode = null; done = false; pts = []; live = null; release(); render(); } },
  };
  const release = () => {
    map.getCanvas().style.cursor = '';
    setTimeout(() => map.doubleClickZoom.enable(), 300);
  };

  map.on('click', (e) => {
    if (!api.active) return;
    const p = e.lngLat.toArray();
    const last = pts.at(-1);
    // The second click of a double-click lands on the point just placed.
    if (last) {
      const a = map.project(last);
      if (Math.hypot(a.x - e.point.x, a.y - e.point.y) < 6) return;
    }
    if (mode !== 'distance' && pts.length > 2) {
      const a = map.project(pts[0]);
      if (Math.hypot(a.x - e.point.x, a.y - e.point.y) < 10) { api.finish(); return; }
    }
    pts.push(p);
    render();
  });
  map.on('dblclick', () => api.finish());
  map.on('mousemove', (e) => { if (api.active && pts.length) { live = e.lngLat.toArray(); render(); } });
  document.addEventListener('keydown', (e) => {
    if (!mode || e.target.closest?.('input, select')) return;
    if (e.key === 'Escape') api.cancel();
    if (e.key === 'Enter' && !e.target.closest('button')) api.finish();
    if (e.key === 'Backspace') { e.preventDefault(); api.undo(); }
  });
  return api;
}
