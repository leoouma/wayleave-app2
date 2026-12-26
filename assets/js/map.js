// The map: basemaps, the project's own layers, and how state maps to styling.
import * as maplibregl from '../../vendor/maplibre/maplibre-gl.mjs';
import { DATA_URLS, DESIGN_WIDTH } from './data.js';

const OFM = 'https://tiles.openfreemap.org/styles/';
const raster = (tiles, attribution, maxzoom) => ({
  version: 8,
  sources: { base: { type: 'raster', tiles: [tiles], tileSize: 256, maxzoom, attribution } },
  layers: [{ id: 'base', type: 'raster', source: 'base' }],
});
export const BASEMAPS = {
  light: { name: 'Light', style: `${OFM}positron` },
  dark: { name: 'Dark', style: `${OFM}dark`, dark: true },
  streets: { name: 'Streets', style: `${OFM}liberty` },
  satellite: {
    name: 'Satellite',
    dark: true,
    style: raster('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community', 18),
  },
  osm: {
    name: 'OpenStreetMap',
    style: raster('https://tile.openstreetmap.org/{z}/{x}/{y}.png', '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', 19),
  },
};
const PLAIN = (dark) => ({ version: 8, sources: {}, layers: [{ id: 'plain', type: 'background', paint: { 'background-color': dark ? '#1a2434' : '#e9edf1' } }] });

export const COLORS = {
  light: { route: '#c81e4a', crossed: '#c9731a', valued: '#1667c7', clear: '#6b7a8d', edge: '#ffffff', ink: '#14233c' },
  dark: { route: '#ff5c80', crossed: '#f0a240', valued: '#5ba3f5', clear: '#a9b7c8', edge: '#0e1626', ink: '#ffffff' },
};

const DEM = { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 14, attribution: 'Terrain: Tilezen, SRTM' };
const empty = { type: 'FeatureCollection', features: [] };

// Line width in ground metres: pixel size doubles with every zoom level.
const metresWide = (m, lat = -3.4) => {
  const px0 = m / (78271.517 * Math.cos((lat * Math.PI) / 180));
  return ['interpolate', ['exponential', 2], ['zoom'], 0, px0, 24, px0 * 2 ** 24];
};

const towerFootprints = (towers) => ({
  type: 'FeatureCollection',
  features: towers.flatMap((t) => {
    // A tapered stack of three blocks reads as a tower without a 3D model.
    const [lng, lat] = t.at;
    const square = (r) => {
      const dy = r / 110574;
      const dx = r / (111320 * Math.cos((lat * Math.PI) / 180));
      return [[[lng - dx, lat - dy], [lng + dx, lat - dy], [lng + dx, lat + dy], [lng - dx, lat + dy], [lng - dx, lat - dy]]];
    };
    return [[9, 0, 0.45], [5.5, 0.45, 0.8], [2.5, 0.8, 1]].map(([r, from, to]) => ({
      type: 'Feature', properties: { from: from * t.h, to: to * t.h }, geometry: { type: 'Polygon', coordinates: square(r) },
    }));
  }),
});

function parcelFilter({ filter, width, section, ids }) {
  const crossed = width === DESIGN_WIDTH ? ['==', ['get', 'in'], 1] : ['<=', ['get', 'd'], width / 2];
  const valued = ['>', ['coalesce', ['get', 'val'], 0], 0];
  const rules = { in: crossed, valued, unvalued: ['all', crossed, ['!', valued]], flagged: ['!=', ['get', 'flags'], ''] };
  const parts = ['all'];
  if (rules[filter]) parts.push(rules[filter]);
  if (section) parts.push(['==', ['get', 'sec'], section]);
  if (ids) parts.push(['in', ['get', 'i'], ['literal', [...ids]]]);
  return parts;
}

function overlayLayers(state) {
  const c = COLORS[BASEMAPS[state.basemap].dark ? 'dark' : 'light'];
  const on = (key) => ({ visibility: state.layers[key] ? 'visible' : 'none' });
  const crossed = width40(state) ? ['==', ['get', 'in'], 1] : ['<=', ['get', 'd'], state.width / 2];
  const byStatus = (valued, inside, clear) => ['case', ['>', ['coalesce', ['get', 'val'], 0], 0], valued, crossed, inside, clear];
  const filter = parcelFilter(state);
  const only = (i) => ['==', ['get', 'i'], i ?? -1];
  return [
    { id: 'w-hillshade', type: 'hillshade', source: 'w-dem-shade', layout: on('relief'), paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#33415a' } },
    { id: 'w-sub', type: 'line', source: 'w-sub', layout: on('subcounties'), paint: { 'line-color': c.clear, 'line-width': 1.2, 'line-opacity': 0.7 } },
    { id: 'w-parcels', type: 'fill', source: 'w-parcels', filter, layout: on('parcels'), paint: { 'fill-color': byStatus(c.valued, c.crossed, c.clear), 'fill-opacity': byStatus(0.5, 0.4, 0.08) } },
    { id: 'w-parcel-lines', type: 'line', source: 'w-parcels', filter, layout: on('parcels'), paint: { 'line-color': byStatus(c.valued, c.crossed, c.clear), 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.3, 13, 0.7, 16, 1.6], 'line-opacity': byStatus(1, 1, 0.65) } },
    { id: 'w-corridor', type: 'line', source: 'w-line', layout: { ...on('corridor'), 'line-join': 'round' }, paint: { 'line-color': c.route, 'line-width': metresWide(state.width), 'line-opacity': 0.24 } },
    { id: 'w-line-case', type: 'line', source: 'w-line', layout: { ...on('line'), 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': c.edge, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4, 15, 5], 'line-opacity': 0.85 } },
    { id: 'w-line', type: 'line', source: 'w-line', layout: { ...on('line'), 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': c.route, 'line-width': 2.2 } },
    { id: 'w-hover', type: 'line', source: 'w-parcels', filter: only(state.hover), paint: { 'line-color': c.ink, 'line-width': 2 } },
    { id: 'w-selected-case', type: 'line', source: 'w-parcels', filter: only(state.parcel), layout: { 'line-join': 'round' }, paint: { 'line-color': c.edge, 'line-width': 6 } },
    { id: 'w-selected', type: 'line', source: 'w-parcels', filter: only(state.parcel), layout: { 'line-join': 'round' }, paint: { 'line-color': c.ink, 'line-width': 3 } },
    { id: 'w-towers-3d', type: 'fill-extrusion', source: 'w-towers-3d', minzoom: 11, layout: { visibility: state.layers.towers && state.is3d ? 'visible' : 'none' }, paint: { 'fill-extrusion-color': c.route, 'fill-extrusion-base': ['get', 'from'], 'fill-extrusion-height': ['get', 'to'], 'fill-extrusion-opacity': 0.9 } },
    { id: 'w-towers', type: 'circle', source: 'w-towers', layout: on('towers'), paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 4, 14, 6.5], 'circle-color': ['case', only(state.tower), c.ink, c.edge], 'circle-stroke-color': c.route, 'circle-stroke-width': 2.4 } },
    { id: 'w-draw-fill', type: 'fill', source: 'w-draw', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': c.ink, 'fill-opacity': 0.12 } },
    { id: 'w-draw-line', type: 'line', source: 'w-draw', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': c.ink, 'line-width': 2.2, 'line-dasharray': [2, 1.4] } },
    { id: 'w-draw-pts', type: 'circle', source: 'w-draw', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 4.5, 'circle-color': c.edge, 'circle-stroke-color': c.ink, 'circle-stroke-width': 2.2 } },
  ];
}
const width40 = (state) => state.width === DESIGN_WIDTH;

export function createMap(container, state, data, { onError }) {
  const footprints = towerFootprints(data.towers);
  let draw = empty;

  const compose = (base) => {
    const firstLabel = base.layers.findIndex((l) => l.type === 'symbol');
    const cut = firstLabel < 0 ? base.layers.length : firstLabel;
    const ours = overlayLayers(state);
    const drawLayers = ours.filter((l) => l.source === 'w-draw' || l.source.startsWith('w-towers'));
    return {
      ...base,
      sources: {
        ...base.sources,
        // MapLibre renders terrain and hill shading best from separate sources.
        'w-dem': DEM,
        'w-dem-shade': DEM,
        'w-parcels': { type: 'geojson', data: DATA_URLS.parcels },
        'w-line': { type: 'geojson', data: DATA_URLS.centerline },
        'w-towers': { type: 'geojson', data: DATA_URLS.towers },
        'w-sub': { type: 'geojson', data: DATA_URLS.subcounties },
        'w-towers-3d': { type: 'geojson', data: footprints },
        'w-draw': { type: 'geojson', data: draw },
      },
      // Place names stay readable above the parcels.
      layers: [...base.layers.slice(0, cut), ...ours.filter((l) => !drawLayers.includes(l)), ...base.layers.slice(cut), ...drawLayers],
      ...(state.is3d ? { terrain: { source: 'w-dem', exaggeration: 1.5 } } : {}),
    };
  };

  const map = new maplibregl.Map({
    container,
    style: compose(PLAIN(BASEMAPS[state.basemap].dark)),
    bounds: state.home, fitBoundsOptions: { padding: 40 },
    hash: 'map', maxPitch: 75, minZoom: 6, attributionControl: false,
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 110 }), 'bottom-left');
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

  let applied = new Map(overlayLayers(state).map((l) => [l.id, l]));
  let request = 0;

  async function setBasemap() {
    const mine = ++request;
    const spec = BASEMAPS[state.basemap];
    let base = spec.style;
    if (typeof base === 'string') {
      try {
        const res = await fetch(base);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        base = await res.json();
      } catch {
        base = PLAIN(spec.dark);
        if (mine === request) onError(`The ${spec.name.toLowerCase()} background map could not be loaded. The project layers still work.`);
      }
    }
    if (mine !== request) return;
    applied = new Map(overlayLayers(state).map((l) => [l.id, l]));
    map.setStyle(compose(base));
  }

  /** Push whatever changed in state to the map, property by property. */
  function sync() {
    if (!map.style || !map.getLayer('w-parcels')) { map.once('styledata', sync); return; }
    for (const layer of overlayLayers(state)) {
      const before = applied.get(layer.id);
      const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
      if (layer.filter && changed(layer.filter, before.filter)) map.setFilter(layer.id, layer.filter);
      for (const [k, v] of Object.entries(layer.paint ?? {})) if (changed(v, before.paint[k])) map.setPaintProperty(layer.id, k, v);
      for (const [k, v] of Object.entries(layer.layout ?? {})) if (changed(v, before.layout?.[k])) map.setLayoutProperty(layer.id, k, v);
      applied.set(layer.id, layer);
    }
  }

  function set3d(on) {
    map.setTerrain(on ? { source: 'w-dem', exaggeration: 1.5 } : null);
    sync();
  }

  // Tower and sub-county names are HTML so they work on every basemap.
  const labels = [
    // Listed first wins the space, so the ends of the line come before the angle points.
    ...[...data.towers].sort((a, b) => b.type.localeCompare(a.type)).map((t) => ({ key: 'towers', text: t.tid, at: t.at, cls: 'lbl lbl-tower' })),
    ...data.subcounties.map((s) => ({ key: 'subcounties', text: s.name, at: s.at, cls: 'lbl lbl-sub' })),
  ].map((l) => {
    const el = document.createElement('div');
    el.className = l.cls;
    el.textContent = l.text;
    const marker = new maplibregl.Marker({ element: el, anchor: l.key === 'towers' ? 'left' : 'center', offset: l.key === 'towers' ? [9, 0] : [0, 0] }).setLngLat(l.at).addTo(map);
    return { ...l, el, marker };
  });
  function placeLabels() {
    const boxes = [];
    const zoom = map.getZoom();
    for (const l of labels) {
      let show = state.layers[l.key] && (l.key === 'towers' ? zoom > 8.5 : zoom < 12.5);
      if (show) {
        const p = map.project(l.at);
        const w = l.text.length * 7 + 14;
        const box = l.key === 'towers' ? [p.x, p.y - 9, p.x + w, p.y + 9] : [p.x - w / 2, p.y - 9, p.x + w / 2, p.y + 9];
        show = !boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]);
        if (show) boxes.push(box);
      }
      l.visible = show;
      l.el.classList.toggle('off', !show);
    }
  }
  map.on('move', placeLabels);
  map.on('resize', placeLabels);
  placeLabels();

  const cursor = document.createElement('div');
  cursor.className = 'route-cursor';
  const cursorMarker = new maplibregl.Marker({ element: cursor });

  return {
    map, setBasemap, sync, set3d, placeLabels,
    visibleLabels: () => labels.filter((l) => l.visible),
    setDraw(fc) { draw = fc; map.getSource('w-draw')?.setData(fc); },
    setCursor(at) { if (at) cursorMarker.setLngLat(at).addTo(map); else cursorMarker.remove(); },
    pin(at) { return new maplibregl.Marker({ color: '#14233c' }).setLngLat(at).addTo(map); },
  };
}
