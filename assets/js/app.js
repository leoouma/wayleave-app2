import {
  DESIGN_WIDTH, FILTERS, FLAGS, STATUS, bboxOf, esc, ha, isCrossed, kes, kesShort, km, loadData, metres, num, statusOf, toCsv, toGeoJson,
} from './data.js';
import { BASEMAPS, createMap } from './map.js';
import { createDraw, inPolygon, pathLength, polygonArea } from './draw.js';
import { createStrip } from './strip.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const icon = (name) => `<svg class="ico" aria-hidden="true"><use href="#i-${name}" /></svg>`;
const small = matchMedia('(max-width: 820px)');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const theme = () => document.documentElement.dataset.theme;
const state = {
  tab: 'overview',
  basemap: theme() === 'dark' ? 'dark' : 'light',
  layers: { parcels: true, corridor: true, line: true, towers: true, subcounties: true, relief: false },
  is3d: false,
  width: DESIGN_WIDTH,
  filter: 'all', section: '', ids: null, sort: 'route',
  parcel: null, tower: null, hover: null,
  home: null,
};

let data;
let gis;
let draw;
let strip;
let placePin;

/* ---------- small helpers ---------- */

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

function download(name, type, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const padding = () => {
  if (!small.matches) return { top: 60, right: 70, bottom: 50, left: 60 };
  const covered = $('#panel').getBoundingClientRect().height;
  const free = $('.stage').clientHeight - covered;
  // With the sheet fully open there is no visible map to frame.
  return { top: 40, right: 60, bottom: free > 160 ? covered + 24 : 40, left: 30 };
};
const fit = (bbox, maxZoom = 16.5) => gis?.map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: padding(), maxZoom, duration: calm.matches ? 0 : 1100 });
const fly = (at, zoom) => gis?.map.flyTo({ center: at, zoom, padding: padding(), retainPadding: false, animate: !calm.matches, duration: 1100 });

const crossedList = () => data.parcels.filter((p) => isCrossed(p, state.width)).sort((a, b) => a.k0 - b.k0 || a.k1 - b.k1);

function visibleParcels() {
  const test = FILTERS[state.filter][1];
  const list = data.parcels.filter((p) => test(p, state.width) && (!state.section || p.sec === state.section) && (!state.ids || state.ids.has(p.i)));
  const by = {
    route: (a, b) => b.in - a.in || a.k0 - b.k0,
    id: (a, b) => a.pid.localeCompare(b.pid, 'en', { numeric: true }),
    overlap: (a, b) => b.over - a.over,
    valuation: (a, b) => (b.val ?? -1) - (a.val ?? -1) || b.over - a.over,
  };
  return list.sort(by[state.sort]);
}

/* ---------- navigation between panes ---------- */

function showTab(tab) {
  const leavingCorridor = state.tab === 'corridor' && tab !== 'corridor';
  state.tab = tab;
  if (leavingCorridor && state.width !== DESIGN_WIDTH) setWidth(DESIGN_WIDTH);
  clearSelection();
}
function clearSelection() {
  state.parcel = state.tower = null;
  setHashValue(null);
  renderPanes();
  gis?.sync();
  strip?.draw();
}
function renderPanes() {
  const detail = state.parcel != null || state.tower != null;
  for (const b of $$('#tabs [role=tab]')) {
    const on = b.dataset.tab === state.tab;
    b.setAttribute('aria-selected', on);
    b.tabIndex = on ? 0 : -1;
  }
  for (const p of $$('.panes > .pane')) p.hidden = detail ? p.id !== 'pane-detail' : p.id !== `pane-${state.tab}`;
  if (detail) renderDetail();
  else if (state.tab === 'parcels') renderParcels();
}

function setHashValue(value) {
  const parts = location.hash.slice(1).split('&').filter((s) => s && !/^(parcel|tower)=/.test(s));
  if (value) parts.push(value);
  history.replaceState(null, '', parts.length ? `#${parts.join('&')}` : location.pathname + location.search);
}

function openSheet() { if (small.matches && $('#panel').dataset.size === 'peek') $('#panel').dataset.size = 'half'; }

function selectParcel(i, { zoom = true } = {}) {
  state.parcel = i;
  state.tower = null;
  const p = data.parcels[i];
  setHashValue(`parcel=${encodeURIComponent(p.pid)}`);
  openSheet();
  renderPanes();
  gis?.sync();
  strip?.draw();
  if (zoom) fit(p.bbox);
}
function selectTower(i, { zoom = true } = {}) {
  state.tower = i;
  state.parcel = null;
  const t = data.towers.find((x) => x.i === i);
  setHashValue(`tower=${encodeURIComponent(t.tid)}`);
  openSheet();
  renderPanes();
  gis?.sync();
  strip?.draw();
  if (zoom) fly(t.at, 14.5);
}

/* ---------- overview ---------- */

function renderOverview() {
  const crossed = crossedList();
  const valued = crossed.filter((p) => p.val > 0);
  const total = valued.reduce((s, p) => s + p.val, 0);
  const area = crossed.reduce((s, p) => s + p.over, 0);
  const flagged = data.parcels.filter((p) => p.flags.length).length;
  const counts = new Map();
  for (const p of crossed) counts.set(p.sec, (counts.get(p.sec) ?? 0) + 1);
  const sections = [...counts].sort((a, b) => b[1] - a[1]);
  const max = sections[0][1];
  const row = ([name, n]) => `
    <li><button type="button" class="bar-row" data-section="${esc(name)}">
      <span class="bar-name">${esc(name)}</span><span class="bar-n">${n}</span>
      <span class="bar-track"><span style="width:${(n / max) * 100}%"></span></span>
    </button></li>`;
  $('#pane-overview').innerHTML = `
    <p class="lead">Land and towers along the proposed 220 kV line from Malindi through Weru to Kilifi.</p>
    <div class="hero"><strong>${num(crossed.length)}</strong><span>land parcels crossed by the ${DESIGN_WIDTH} m wayleave</span></div>
    <button type="button" class="progress" data-filter="valued">
      <span class="progress-head"><b>${num(valued.length)} of ${num(crossed.length)}</b> have a valuation recorded</span>
      <span class="meter"><span style="width:${(valued.length / crossed.length) * 100}%"></span></span>
      <span class="progress-foot">${kesShort(total)} valued so far</span>
    </button>
    <dl class="facts facts-grid">
      <div><dt>Line length</dt><dd>${km(data.profile.totalKm)}</dd></div>
      <div><dt>Towers mapped</dt><dd>${data.towers.length}</dd></div>
      <div><dt>Parcel land in wayleave</dt><dd>${num(area, 1)} ha</dd></div>
      <div><dt>Parcels mapped</dt><dd>${num(data.parcels.length)}</dd></div>
    </dl>
    <button type="button" class="notice" data-filter="flagged">${icon('warn')}<span><b>${flagged} records need checking</b> for areas or positions that do not add up.</span>${icon('next')}</button>
    <h2>Crossed parcels by registration section</h2>
    <ul class="bars">${sections.slice(0, 8).map(row).join('')}</ul>
    <details class="more"><summary>Show ${sections.length - 8} more sections</summary><ul class="bars">${sections.slice(8).map(row).join('')}</ul></details>
    <p class="foot">Leonard Ouma, University of Nairobi. A case study in wayleave management.</p>`;
}

/* ---------- parcel list ---------- */

const ROW = 58;
let listed = [];

function buildParcels() {
  const names = [...new Set(data.parcels.map((p) => p.sec))].sort((a, b) => a.localeCompare(b));
  $('#pane-parcels').innerHTML = `
    <div class="list-head">
      <div class="chips" role="group" aria-label="Filter parcels">${Object.entries(FILTERS).map(([k, [name]]) => `<button type="button" class="chip" data-filter="${k}">${name}</button>`).join('')}</div>
      <div class="selects">
        <label>Section<select id="f-section"><option value="">All sections</option>${names.map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>
        <label>Sort by<select id="f-sort"><option value="route">Position on route</option><option value="id">Parcel ID</option><option value="overlap">Wayleave area</option><option value="valuation">Valuation</option></select></label>
      </div>
      <div class="drawn" id="f-drawn" hidden><span></span><button type="button" class="text-btn" id="f-drawn-clear">Clear</button></div>
      <div class="list-sum"><span id="f-count" aria-live="polite"></span>
        <span class="downloads">${icon('down')}<button type="button" class="text-btn" id="f-csv">CSV</button><button type="button" class="text-btn" id="f-geo">GeoJSON</button></span></div>
    </div>
    <div class="rows" id="rows" tabindex="-1"><div class="rows-inner"></div></div>`;
  $('#f-section').onchange = (e) => { state.section = e.target.value; filtersChanged(true); };
  $('#f-sort').onchange = (e) => { state.sort = e.target.value; renderParcels(true); };
  $('#f-drawn-clear').onclick = () => { state.ids = null; draw?.cancel(); filtersChanged(); };
  $('#f-csv').onclick = () => download('wayleave-parcels.csv', 'text/csv', toCsv(listed, state.width));
  $('#f-geo').onclick = () => download('wayleave-parcels.geojson', 'application/geo+json', toGeoJson(listed, state.width));
  $('#rows').onscroll = paintRows;
  new ResizeObserver(paintRows).observe($('#rows'));
}
function filtersChanged(zoom = false) {
  renderParcels(true);
  gis?.sync();
  if (zoom && listed.length && (state.section || state.filter !== 'all')) {
    fit(listed.reduce((b, p) => [Math.min(b[0], p.bbox[0]), Math.min(b[1], p.bbox[1]), Math.max(b[2], p.bbox[2]), Math.max(b[3], p.bbox[3])], [180, 90, -180, -90]));
  }
}
function renderParcels(top = false) {
  listed = visibleParcels();
  for (const c of $$('#pane-parcels .chip')) c.setAttribute('aria-pressed', c.dataset.filter === state.filter);
  $('#f-section').value = state.section;
  $('#f-sort').value = state.sort;
  $('#f-drawn').hidden = !state.ids;
  if (state.ids) $('#f-drawn span').textContent = 'Only parcels inside the area you drew.';
  const inside = listed.reduce((s, p) => s + p.over, 0);
  $('#f-count').textContent = listed.length ? `${num(listed.length)} ${listed.length === 1 ? 'parcel' : 'parcels'}, ${num(inside, 1)} ha in the ${DESIGN_WIDTH} m wayleave` : 'No parcels';
  $('#f-csv').disabled = $('#f-geo').disabled = !listed.length;
  if (top) $('#rows').scrollTop = 0;
  paintRows();
}
function paintRows() {
  const box = $('#rows');
  const inner = box.firstElementChild;
  if (!listed.length) {
    inner.style.height = 'auto';
    inner.innerHTML = '<div class="empty"><p>No parcels match these filters.</p><button type="button" class="btn" data-filter="reset">Show all parcels</button></div>';
    return;
  }
  inner.style.height = `${listed.length * ROW}px`;
  const from = Math.max(0, Math.floor(box.scrollTop / ROW) - 4);
  const to = Math.min(listed.length, Math.ceil((box.scrollTop + (box.clientHeight || 600)) / ROW) + 4);
  inner.innerHTML = listed.slice(from, to).map((p, n) => {
    const st = statusOf(p, state.width);
    const right = p.val > 0 ? kesShort(p.val) : p.in ? ha(p.over) : `${metres(p.d)} away`;
    return `<button type="button" class="row" style="top:${(from + n) * ROW}px" data-parcel="${p.i}">
      <span class="dot ${st}" title="${STATUS[st]}"></span>
      <span class="row-main"><b>${esc(p.pid)}</b><small>${[p.sub, `km ${p.k0.toFixed(1)}`].filter(Boolean).join(', ')}</small></span>
      <span class="row-side">${right}${p.flags.length ? `<i title="Needs checking">${icon('warn')}</i>` : ''}</span></button>`;
  }).join('');
}

/* ---------- corridor width ---------- */

function buildCorridor() {
  $('#pane-corridor').innerHTML = `
    <h2>Try a different corridor width</h2>
    <p>See how many parcels the line would affect if the wayleave were narrower or wider than the ${DESIGN_WIDTH} m design.</p>
    <div class="hero"><strong id="c-count"></strong><span id="c-label"></span></div>
    <label class="slider"><span>Total width <output id="c-width"></output></span>
      <input type="range" id="c-range" min="10" max="200" step="5" /></label>
    <div class="scale"><span>10 m</span><span>200 m</span></div>
    <div class="btn-row"><button type="button" class="btn" id="c-reset">Back to ${DESIGN_WIDTH} m</button><button type="button" class="btn" id="c-list">List these parcels</button></div>
    <h2>By sub-county</h2>
    <table class="table"><thead><tr><th>Sub-county</th><th id="c-th"></th><th>Change from ${DESIGN_WIDTH} m</th></tr></thead><tbody id="c-body"></tbody></table>
    <p class="note">A parcel counts when its boundary lies within half the width of the centreline.</p>`;
  $('#c-range').oninput = (e) => setWidth(Number(e.target.value));
  $('#c-reset').onclick = () => setWidth(DESIGN_WIDTH);
  $('#c-list').onclick = () => {
    state.ids = null; state.section = ''; state.filter = 'in'; state.tab = 'parcels';
    renderPanes(); gis?.sync();
  };
}
function setWidth(w) {
  state.width = w;
  $('#c-range').value = w;
  $('#c-range').style.setProperty('--at', `${((w - 10) / 190) * 100}%`);
  $('#c-width').textContent = `${w} m`;
  const tally = (width) => {
    const m = new Map();
    for (const p of data.parcels) if (isCrossed(p, width)) { const s = p.sub ?? 'Not matched'; m.set(s, (m.get(s) ?? 0) + 1); }
    return m;
  };
  const [now, base] = [tally(w), tally(DESIGN_WIDTH)];
  const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  const signed = (n) => (n > 0 ? `+${num(n)}` : n < 0 ? `−${num(-n)}` : '0');
  const change = sum(now) - sum(base);
  $('#c-count').textContent = num(sum(now));
  $('#c-label').textContent = change ? `parcels crossed, ${num(Math.abs(change))} ${change > 0 ? 'more' : 'fewer'} than the design` : 'parcels crossed at the design width';
  $('#c-th').textContent = `At ${w} m`;
  $('#c-body').innerHTML = [...new Set([...base.keys(), ...now.keys()])].sort((a, b) => (base.get(b) ?? 0) - (base.get(a) ?? 0))
    .map((s) => `<tr><td>${esc(s)}</td><td>${now.get(s) ?? 0}</td><td>${signed((now.get(s) ?? 0) - (base.get(s) ?? 0))}</td></tr>`).join('');
  gis?.sync();
  strip?.draw();
}

/* ---------- map settings ---------- */

const LAYER_NAMES = {
  parcels: ['Land parcels', 'crossed'], corridor: ['Wayleave corridor', 'corridor'], line: ['Centreline', 'line'],
  towers: ['Towers', 'tower'], subcounties: ['Sub-county boundaries', 'sub'], relief: ['Hill shading', 'relief'],
};
function buildLayers() {
  $('#pane-layers').innerHTML = `
    <h2>Background</h2>
    <div class="bases" role="radiogroup" aria-label="Background map">${Object.entries(BASEMAPS).map(([k, b]) => `<label class="base base-${k}"><input type="radio" name="base" value="${k}" ${k === state.basemap ? 'checked' : ''} /><span class="swatch"></span><span>${b.name}</span></label>`).join('')}</div>
    <h2>Layers</h2>
    <ul class="layers">${Object.entries(LAYER_NAMES).map(([k, [name, key]]) => `<li><label><span class="key key-${key}"></span><span>${name}</span><input type="checkbox" class="switch" data-layer="${k}" ${state.layers[k] ? 'checked' : ''} /></label></li>`).join('')}
      <li><label><span class="key key-3d">${icon('3d')}</span><span>3D terrain and towers</span><input type="checkbox" class="switch" id="l-3d" /></label></li></ul>
    <h2>Parcel colours</h2>
    <ul class="legend legend-col">${Object.entries(STATUS).map(([k, name]) => `<li><span class="dot ${k}"></span>${name}</li>`).join('')}</ul>
    <p class="note">In 3D, ground height is shown at 1.5 times its real scale.</p>`;
  $$('input[name=base]').forEach((r) => { r.onchange = () => setBasemap(r.value); });
  $$('[data-layer]').forEach((c) => { c.onchange = () => { state.layers[c.dataset.layer] = c.checked; gis?.sync(); gis?.placeLabels(); }; });
  $('#l-3d').onchange = (e) => set3d(e.target.checked);
}
function setBasemap(name) {
  state.basemap = name;
  $('.stage').dataset.base = BASEMAPS[name].dark ? 'dark' : 'light';
  $$('input[name=base]').forEach((r) => { r.checked = r.value === name; });
  gis?.setBasemap();
}
function set3d(on) {
  state.is3d = on;
  $('#t-3d').setAttribute('aria-pressed', on);
  $('#l-3d').checked = on;
  gis?.set3d(on);
  gis?.map.easeTo({ pitch: on ? 62 : 0, bearing: on ? -20 : 0, zoom: on ? Math.max(gis.map.getZoom(), 11.5) : gis.map.getZoom(), duration: calm.matches ? 0 : 1000 });
}

/* ---------- parcel and tower details ---------- */

const fact = (name, value, note) => `<div><dt>${name}${note ? `<small>${note}</small>` : ''}</dt><dd>${value ?? '<span class="none">Not recorded</span>'}</dd></div>`;
const stepper = (prev, next, kind) => `
  <div class="stepper"><button type="button" class="btn" data-${kind}="${prev ?? ''}" ${prev == null ? 'disabled' : ''}>${icon('back')}Towards Malindi</button>
  <button type="button" class="btn" data-${kind}="${next ?? ''}" ${next == null ? 'disabled' : ''}>Towards Kilifi${icon('next')}</button></div>`;
const detailTop = () => `<div class="detail-top"><button type="button" class="text-btn" data-act="back">${icon('back')}Back</button><button type="button" class="text-btn" data-act="link">${icon('link')}Copy link</button></div>`;

function renderDetail() {
  const pane = $('#pane-detail');
  pane.scrollTop = 0;
  if (state.tower != null) {
    const n = data.towers.findIndex((t) => t.i === state.tower);
    const t = data.towers[n];
    const host = t.pid && data.byPid.get(t.pid);
    pane.innerHTML = `${detailTop()}
      <p class="kind">${t.type === 'TT' ? 'Terminal tower' : 'Angle tower'}</p><h2 class="title">${esc(t.tid)}</h2>
      <dl class="facts">${fact('Height', `${num(t.h, 2)} m`)}${fact('Forward span', t.span ? metres(t.span) : 'End of section', 'to the next mapped tower')}
      ${fact('Ground elevation', `${num(t.elev)} m`)}${fact('Position on route', `km ${t.km.toFixed(1)}`)}
      ${fact('Coordinates', `${t.at[1].toFixed(5)}, ${t.at[0].toFixed(5)}`)}
      ${fact('Stands on parcel', host ? `<button type="button" class="link" data-parcel="${host.i}">${esc(host.pid)}</button>` : esc(t.pidText ?? ''))}</dl>
      <div class="btn-row"><button type="button" class="btn primary" data-act="zoom">Zoom to tower</button></div>
      ${stepper(data.towers[n - 1]?.i, data.towers[n + 1]?.i, 'tower')}`;
    return;
  }
  const p = data.parcels[state.parcel];
  const st = statusOf(p, state.width);
  const route = crossedList();
  const n = route.indexOf(p);
  const near = data.towers.reduce((a, b) => (Math.abs(b.km - p.k0) < Math.abs(a.km - p.k0) ? b : a));
  const share = p.in && p.area ? Math.min(100, (p.over / p.area) * 100) : null;
  pane.innerHTML = `${detailTop()}
    <p class="kind">Land parcel${p.sub ? `, ${esc(p.sub)} sub-county` : ''}</p><h2 class="title">${esc(p.pid)}</h2>
    <p class="status"><span class="dot ${st}"></span>${STATUS[st]}</p>
    ${p.flags.length ? `<div class="flags">${icon('warn')}<ul>${p.flags.map((f) => `<li>${FLAGS[f]}</li>`).join('')}</ul></div>` : ''}
    ${share != null ? `<div class="share"><span><b>${share < 1 ? 'Under 1%' : `${num(share)}%`}</b> of this parcel lies in the ${DESIGN_WIDTH} m wayleave</span><span class="meter route"><span style="width:${share}%"></span></span></div>` : ''}
    <dl class="facts">
      ${fact('Valuation', p.val == null ? null : kes(p.val))}
      ${fact('Wayleave area', p.trace == null ? null : ha(p.trace), 'as recorded')}
      ${p.in ? fact('Wayleave area', ha(p.over), 'measured on the map') : ''}
      ${fact('Registered area', p.reg == null ? null : `${num(p.reg, 3)} ha`)}
      ${fact('Drawn area', ha(p.area), 'measured on the map')}
      ${p.in ? fact('Position on route', p.k1 - p.k0 < 0.1 ? `km ${p.k0.toFixed(1)}` : `km ${p.k0.toFixed(1)} to ${p.k1.toFixed(1)}`) : fact('Distance to centreline', metres(p.d))}
      ${fact('Nearest tower', `<button type="button" class="link" data-tower="${near.i}">${near.tid}</button>`)}
      ${fact('Coordinates', `${p.at[1].toFixed(5)}, ${p.at[0].toFixed(5)}`)}
    </dl>
    <div class="btn-row"><button type="button" class="btn primary" data-act="zoom">Zoom to parcel</button></div>
    ${n >= 0 ? stepper(route[n - 1]?.i, route[n + 1]?.i, 'parcel') : ''}`;
}

/* ---------- search ---------- */

function buildSearch() {
  const input = $('#q');
  const list = $('#q-list');
  const norm = (s) => s.toLowerCase().replace(/[\s'’.]+/g, '');
  const sections = [...new Set(data.parcels.map((p) => p.sec))];
  const index = [
    ...data.towers.map((t) => ({ key: norm(t.tid), text: t.tid, kind: 'Tower', go: () => selectTower(t.i) })),
    ...data.subcounties.map((s) => ({ key: norm(s.name), text: s.name, kind: 'Sub-county', go: () => fit(s.bbox) })),
    ...sections.map((s) => ({ key: norm(s), text: s, kind: 'Section', go: () => openFiltered('all', s) })),
    ...data.parcels.map((p) => ({ key: norm(p.pid), text: p.pid, kind: 'Parcel', go: () => selectParcel(p.i) })),
  ];
  let hits = [];
  let active = -1;

  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', false); input.removeAttribute('aria-activedescendant'); };
  const paint = () => {
    list.innerHTML = hits.map((h, i) => `<li role="option" id="q-${i}" data-n="${i}" aria-selected="${i === active}"><span>${esc(h.text)}</span><small>${h.kind}</small></li>`).join('');
    list.hidden = !hits.length;
    input.setAttribute('aria-expanded', !list.hidden);
    if (active >= 0) { input.setAttribute('aria-activedescendant', `q-${active}`); $(`#q-${active}`).scrollIntoView({ block: 'nearest' }); }
  };
  const run = () => {
    const raw = input.value.trim();
    const q = norm(raw);
    if (!q) { hits = []; close(); return; }
    const score = (e) => (e.key === q ? 0 : e.key.endsWith(`/${q}`) ? 1 : e.key.startsWith(q) ? 2 : e.key.includes(q) ? 3 : 9);
    hits = index.map((e) => [score(e), e]).filter(([s]) => s < 9).sort((a, b) => a[0] - b[0]).slice(0, 8).map(([, e]) => e);
    if (raw.length > 2) hits.push({ text: `Search Kenya for “${raw}”`, kind: 'Place', stay: true, go: () => places(raw) });
    active = 0;
    paint();
  };
  async function places(q) {
    hits = [{ text: 'Searching…', kind: '', stay: true, go() {} }]; active = -1; paint();
    try {
      const params = new URLSearchParams({ q, format: 'jsonv2', limit: 6, countrycodes: 'ke', viewbox: '39,-4.2,40.4,-2.3' });
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`);
      if (!res.ok) throw new Error(res.status);
      const found = await res.json();
      hits = found.map((r) => ({
        text: r.display_name, kind: 'Place',
        go() { placePin?.remove(); const at = [Number(r.lon), Number(r.lat)]; placePin = gis?.pin(at); fly(at, 13); },
      }));
      if (!hits.length) hits = [{ text: 'No places found in Kenya', kind: '', stay: true, go() {} }];
    } catch { hits = [{ text: 'Place search is not available right now', kind: '', stay: true, go() {} }]; }
    active = 0; paint();
  }
  const choose = (i) => { const h = hits[i]; if (!h) return; h.go(); if (!h.stay) { input.value = ''; close(); input.blur(); } };

  input.oninput = run;
  input.onfocus = () => { if (input.value) run(); };
  input.onblur = () => setTimeout(() => { if (document.activeElement !== input) close(); }, 150);
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (hits.length) { active = (active + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length; paint(); }
    } else if (e.key === 'Enter') choose(Math.max(0, active));
    else if (e.key === 'Escape') { input.value = ''; hits = []; close(); input.blur(); }
  };
  list.onmousedown = (e) => e.preventDefault();
  list.onclick = (e) => { const li = e.target.closest('li'); if (li) choose(Number(li.dataset.n)); };
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.closest?.('input, select')) { e.preventDefault(); input.focus(); }
  });
}

function openFiltered(filter, section = '') {
  Object.assign(state, { filter, section, ids: null, tab: 'parcels', parcel: null, tower: null });
  setHashValue(null);
  openSheet();
  renderPanes();
  filtersChanged(true);
}

/* ---------- drawing ---------- */

const area = (m2) => (m2 >= 1e6 ? `${num(m2 / 1e6, 2)} km²` : `${num(m2 / 1e4, 2)} ha`);
function drawChanged({ mode, done, points, measured, canFinish }) {
  for (const b of $$('[data-draw]')) b.setAttribute('aria-pressed', b.dataset.draw === mode);
  const bar = $('#draw-bar');
  bar.hidden = !mode;
  if (!mode) return;
  if (mode === 'select' && done) {
    const ids = new Set(data.parcels.filter((p) => inPolygon(p.at, points)).map((p) => p.i));
    draw.cancel();
    if (!ids.size) { toast('No parcels have their centre inside that area.'); return; }
    Object.assign(state, { ids, filter: 'all', section: '', tab: 'parcels', parcel: null, tower: null });
    openSheet(); renderPanes(); filtersChanged();
    return;
  }
  const text = mode === 'distance'
    ? measured.length > 1 ? `<b>${metres(pathLength(measured))}</b>` : 'Click the map to start measuring'
    : mode === 'area'
      ? measured.length > 2 ? `<b>${area(polygonArea(measured))}</b> <span>${metres(pathLength([...measured, measured[0]]))} around</span>` : 'Click the map to outline an area'
      : points.length > 2 ? 'Finish to select the parcels inside' : 'Click the map to outline the parcels you want';
  // Keep the buttons in place while the figure updates, so clicks are not lost.
  if (!bar.dataset.ready) {
    bar.innerHTML = '<span class="draw-text"></span><button type="button" class="btn" data-act="finish">Finish</button><button type="button" class="icon-btn" data-act="cancel" aria-label="Clear the drawing">' + icon('x') + '</button>';
    $('[data-act=finish]', bar).onclick = () => draw.finish();
    $('[data-act=cancel]', bar).onclick = () => draw.cancel();
    bar.dataset.ready = '1';
  }
  $('.draw-text', bar).innerHTML = text;
  $('[data-act=finish]', bar).hidden = done || !canFinish;
}

/* ---------- printing ---------- */

function printMap() {
  if (!gis) return;
  const { map } = gis;
  map.once('render', () => {
    const src = map.getCanvas();
    const ratio = src.width / src.clientWidth;
    const canvas = Object.assign(document.createElement('canvas'), { width: src.width, height: src.height });
    const c = canvas.getContext('2d');
    c.drawImage(src, 0, 0);
    c.scale(ratio, ratio);
    c.font = '600 12px Barlow, sans-serif';
    c.textBaseline = 'middle';
    c.lineWidth = 3;
    const dark = BASEMAPS[state.basemap].dark;
    c.strokeStyle = dark ? '#0e1626' : '#fff';
    c.fillStyle = dark ? '#fff' : '#14233c';
    for (const l of gis.visibleLabels()) {
      const p = map.project(l.at);
      c.textAlign = l.key === 'towers' ? 'left' : 'center';
      const x = l.key === 'towers' ? p.x + 11 : p.x;
      c.strokeText(l.text, x, p.y);
      c.fillText(l.text, x, p.y);
    }
    const p = state.parcel != null ? data.parcels[state.parcel] : null;
    const sheet = $('#print-sheet');
    sheet.innerHTML = `<header><h1>Malindi–Weru–Kilifi 220 kV wayleave</h1><p>${p ? `Parcel ${esc(p.pid)}. ${STATUS[statusOf(p, state.width)]}.` : `${num(crossedList().length)} parcels crossed at a corridor width of ${state.width} m.`}</p></header>
      <img alt="" /><footer><ul class="legend">${Object.entries(STATUS).map(([k, name]) => `<li><span class="dot ${k}"></span>${name}</li>`).join('')}</ul>
      <p>Scale bar: ${esc($('.maplibregl-ctrl-scale')?.textContent ?? '')} <span class="print-scale" style="width:${$('.maplibregl-ctrl-scale')?.offsetWidth / src.clientWidth * 100}%"></span></p>
      <p>Printed ${new Date().toLocaleDateString('en-KE', { dateStyle: 'long' })}. ${esc($('.maplibregl-ctrl-attrib-inner')?.textContent ?? '')}</p></footer>`;
    const img = $('img', sheet);
    img.onload = () => window.print();
    img.src = canvas.toDataURL('image/png');
  });
  map.triggerRepaint();
}

/* ---------- wiring ---------- */

function wireChrome() {
  $('#tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) { openSheet(); showTab(b.dataset.tab); } };
  $('#tabs').onkeydown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const tabs = $$('#tabs [role=tab]').filter((b) => b.offsetParent);
    const next = tabs[(tabs.indexOf(e.target) + step + tabs.length) % tabs.length];
    showTab(next.dataset.tab);
    next.focus();
  };
  $('#panel').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.parcel) selectParcel(Number(d.parcel));
    else if (d.tower) selectTower(Number(d.tower));
    else if (d.section) openFiltered('in', d.section);
    else if (d.filter === 'reset') openFiltered('all');
    else if (d.filter && b.classList.contains('chip')) { state.filter = d.filter; filtersChanged(true); }
    else if (d.filter) openFiltered(d.filter);
    else if (d.act === 'back') { clearSelection(); }
    else if (d.act === 'zoom') { if (state.parcel != null) fit(data.parcels[state.parcel].bbox); else fly(data.towers.find((t) => t.i === state.tower).at, 15.5); }
    else if (d.act === 'link') navigator.clipboard.writeText(location.href).then(() => toast('Link copied'), () => toast('Copy the link from the address bar instead'));
  });

  const panel = $('#panel');
  const grab = $('#grab');
  panel.dataset.size = 'half';
  const sizes = ['peek', 'half', 'full'];
  let startY = null;
  let moved = false;
  grab.onpointerdown = (e) => { startY = e.clientY; moved = false; grab.setPointerCapture(e.pointerId); };
  grab.onpointerup = (e) => {
    const dy = e.clientY - startY;
    if (Math.abs(dy) > 24) {
      moved = true;
      const i = sizes.indexOf(panel.dataset.size) + (dy < 0 ? 1 : -1);
      panel.dataset.size = sizes[Math.min(2, Math.max(0, i))];
    }
  };
  grab.onclick = () => { if (!moved) panel.dataset.size = panel.dataset.size === 'half' ? 'peek' : 'half'; };

  const stripEl = $('#strip');
  const placeStrip = () => {
    if (small.matches) $('#pane-route').append(stripEl);
    else {
      $('.app').append(stripEl);
      if (state.tab === 'route') showTab('overview');
    }
  };
  small.addEventListener('change', placeStrip);
  placeStrip();
  $('#strip-legend').innerHTML = '<span><i class="dot crossed"></i>Crossed</span><span><i class="dot valued"></i>Valued</span>';
  $('#strip-toggle').onclick = (e) => {
    const closed = stripEl.classList.toggle('closed');
    e.target.textContent = closed ? 'Show' : 'Hide';
    e.target.setAttribute('aria-expanded', !closed);
  };

  $('#btn-theme').onclick = () => {
    const next = theme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('wayleave-theme', next); } catch { /* private mode */ }
    if (state.basemap === 'light' || state.basemap === 'dark') setBasemap(next);
  };
  $('#btn-print').onclick = printMap;
  $('#t-home').onclick = () => { if (state.is3d) set3d(false); fit(state.home); };
  $('#t-3d').onclick = () => set3d(!state.is3d);
  $('#t-full').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => toast('Full screen is not available here')); };
  $$('[data-draw]').forEach((b) => { b.onclick = () => { if (!draw) return; if (b.getAttribute('aria-pressed') === 'true') draw.cancel(); else { if (small.matches) $('#panel').dataset.size = 'peek'; draw.start(b.dataset.draw); } }; });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !draw?.active && !e.target.closest?.('input, select') && (state.parcel != null || state.tower != null)) clearSelection();
  });
}

function wireMap() {
  const { map } = gis;
  const hits = (point) => {
    const box = [[point.x - 5, point.y - 5], [point.x + 5, point.y + 5]];
    const layers = (ids) => ids.filter((id) => map.getLayer(id));
    const tower = map.queryRenderedFeatures(box, { layers: layers(['w-towers']) })[0];
    if (tower) return { tower: tower.properties.i };
    // Where records overlap, the smallest parcel is the one being pointed at.
    const list = map.queryRenderedFeatures(point, { layers: layers(['w-parcels']) });
    const p = list.map((f) => data.parcels[f.properties.i]).sort((a, b) => a.area - b.area)[0];
    return p ? { parcel: p.i } : {};
  };
  const readout = $('#readout');
  map.on('mousemove', (e) => {
    const where = `${Math.abs(e.lngLat.lat).toFixed(5)}° ${e.lngLat.lat < 0 ? 'S' : 'N'}, ${e.lngLat.lng.toFixed(5)}° E`;
    if (draw.active) { readout.textContent = where; return; }
    const h = hits(e.point);
    map.getCanvas().style.cursor = h.parcel != null || h.tower != null ? 'pointer' : '';
    const name = h.parcel != null ? data.parcels[h.parcel].pid : h.tower != null ? data.towers.find((t) => t.i === h.tower).tid : '';
    readout.innerHTML = `${name ? `<b>${esc(name)}</b>` : ''}${where}`;
    if (state.hover !== (h.parcel ?? null)) { state.hover = h.parcel ?? null; gis.sync(); }
  });
  map.on('mouseout', () => { readout.textContent = ''; if (state.hover != null) { state.hover = null; gis.sync(); } });
  map.on('click', (e) => {
    if (draw.active) return;
    const h = hits(e.point);
    if (h.tower != null) selectTower(h.tower, { zoom: false });
    else if (h.parcel != null) selectParcel(h.parcel, { zoom: false });
    else if (state.parcel != null || state.tower != null) clearSelection();
  });
}

function openFromLink() {
  // URLSearchParams also reads the form the map library rewrites links into.
  const get = (k) => new URLSearchParams(location.hash.slice(1)).get(k);
  const p = data.byPid.get(get('parcel'));
  const t = data.towers.find((x) => x.tid === get('tower'));
  if (p) selectParcel(p.i);
  else if (t) selectTower(t.i);
}

async function start() {
  try { data = await loadData(); } catch (err) {
    console.error(err);
    $('#pane-overview').innerHTML = '<div class="empty"><p>The parcel data could not be loaded. Check your connection and try again.</p><button type="button" class="btn primary" onclick="location.reload()">Try again</button></div>';
    return;
  }
  const pts = data.profile.points;
  state.home = bboxOf({ coordinates: pts.map((p) => [p[2], p[3]]) });

  renderOverview();
  buildParcels();
  buildCorridor();
  buildLayers();
  buildSearch();
  wireChrome();
  setWidth(DESIGN_WIDTH);
  renderPanes();

  strip = createStrip($('#strip-body'), data, state, {
    onHover: (at) => gis?.setCursor(at),
    onPick: ({ at, parcel }) => { if (parcel) selectParcel(parcel.i, { zoom: false }); fly(at, 14.5); },
  });
  // Checked first: the map writes its own position to the address as it opens.
  const linkedView = /(?:#|&)map=/.test(location.hash);
  try {
    gis = createMap('map', state, data, { onError: toast });
  } catch (err) {
    console.error(err);
    $('#map').innerHTML = '<div class="empty"><p>This browser cannot draw the map because WebGL 2 is turned off or missing. The parcel list still works.</p></div>';
    openFromLink();
    return;
  }
  draw = createDraw(gis, { onChange: drawChanged });
  wireMap();
  $('.stage').dataset.base = BASEMAPS[state.basemap].dark ? 'dark' : 'light';
  gis.setBasemap();
  if (!linkedView) gis.map.once('load', () => { if (state.parcel == null && state.tower == null) gis.map.fitBounds([state.home.slice(0, 2), state.home.slice(2)], { padding: padding(), duration: 0 }); });
  openFromLink();
}
start();
