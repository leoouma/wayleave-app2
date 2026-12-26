// Loads the prepared layers and answers questions about them.
export const DESIGN_WIDTH = 40;

const url = (name) => new URL(`../data/${name}`, import.meta.url).href;
export const DATA_URLS = {
  parcels: url('parcels.geojson'),
  towers: url('towers.geojson'),
  centerline: url('centerline.geojson'),
  subcounties: url('subcounties.geojson'),
};

const getJson = async (u) => {
  const res = await fetch(u);
  if (!res.ok) throw new Error(`${u}: HTTP ${res.status}`);
  return res.json();
};

export async function loadData() {
  const [parcels, towers, subcounties, profile] = await Promise.all([
    getJson(DATA_URLS.parcels), getJson(DATA_URLS.towers), getJson(DATA_URLS.subcounties), getJson(url('profile.json')),
  ]);
  const nums = (s) => s.split(',').map(Number);
  const P = parcels.features.map((f) => ({
    ...f.properties,
    at: nums(f.properties.at),
    bbox: nums(f.properties.bbox),
    flags: f.properties.flags ? f.properties.flags.split(',') : [],
    geometry: f.geometry,
  }));
  const T = towers.features.map((f) => ({ ...f.properties, at: f.geometry.coordinates }));
  const S = subcounties.features.map((f) => ({ name: f.properties.name, at: nums(f.properties.at), bbox: bboxOf(f.geometry) }));
  return { parcels: P, towers: T, subcounties: S, profile, byPid: new Map(P.map((p) => [p.pid, p])) };
}

export function bboxOf(geometry) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c) => {
    if (typeof c[0] !== 'number') return c.forEach(walk);
    b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]);
    b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]);
  };
  walk(geometry.coordinates);
  return b;
}

// At the design width we use the surveyed corridor polygon; at any other width
// a parcel counts when it lies within half that width of the centreline.
export const isCrossed = (p, width) => (width === DESIGN_WIDTH ? p.in === 1 : p.d <= width / 2);
export const statusOf = (p, width) => (p.val > 0 ? 'valued' : isCrossed(p, width) ? 'crossed' : 'clear');

export const STATUS = {
  valued: 'Crossed, valuation recorded',
  crossed: 'Crossed, no valuation yet',
  clear: 'Outside the wayleave',
};

export const FILTERS = {
  all: ['All', () => true],
  in: ['Crossed', (p, w) => isCrossed(p, w)],
  valued: ['Valued', (p) => p.val > 0],
  unvalued: ['No valuation', (p, w) => isCrossed(p, w) && !(p.val > 0)],
  flagged: ['To check', (p) => p.flags.length > 0],
};

export const FLAGS = {
  'negative-area': 'The registered area is zero or negative, so it cannot be right.',
  'area-mismatch': 'The registered area differs from the drawn boundary by more than 10%.',
  'outside-corridor': 'The record has a wayleave area, but the parcel is drawn outside the corridor.',
  'zero-valuation': 'A valuation is recorded, but the amount is zero.',
};

const nf = (d) => new Intl.NumberFormat('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: d });
const formats = [0, 1, 2, 3].map(nf);
export const num = (n, d = 0) => formats[d].format(n);
export const ha = (n) => (n == null ? null : n > 0 && n < 0.001 ? 'under 0.001 ha' : `${num(n, 3)} ha`);
export const kes = (n) => `KES ${num(n)}`;
export const kesShort = (n) => (n >= 1e6 ? `KES ${num(n / 1e6, 1)}M` : kes(n));
export const km = (n) => `${n.toFixed(1)} km`;
export const metres = (n) => (n >= 1000 ? `${num(n / 1000, 2)} km` : `${num(n)} m`);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSV_COLUMNS = [
  ['Parcel ID', (p) => p.pid], ['Registration section', (p) => p.sec], ['Sub-county', (p) => p.sub],
  ['Status', (p, w) => STATUS[statusOf(p, w)]], ['Registered area (ha)', (p) => p.reg], ['Drawn area (ha)', (p) => p.area],
  ['Recorded wayleave area (ha)', (p) => p.trace], ['Measured wayleave area, 40 m (ha)', (p) => p.over],
  ['Valuation (KES)', (p) => p.val], ['Distance to centreline (m)', (p) => p.d], ['Chainage from (km)', (p) => p.k0],
  ['Chainage to (km)', (p) => p.k1], ['Longitude', (p) => p.at[0]], ['Latitude', (p) => p.at[1]],
  ['To check', (p) => p.flags.map((f) => FLAGS[f]).join(' ')],
];
export function toCsv(list, width) {
  const cell = (v) => (v == null ? '' : /[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);
  return '\ufeff' + [CSV_COLUMNS.map((c) => cell(c[0])), ...list.map((p) => CSV_COLUMNS.map((c) => cell(c[1](p, width))))].map((r) => r.join(',')).join('\r\n');
}
export function toGeoJson(list, width) {
  return JSON.stringify({
    type: 'FeatureCollection',
    features: list.map((p) => ({ type: 'Feature', properties: Object.fromEntries(CSV_COLUMNS.map(([name, get]) => [name, get(p, width)])), geometry: p.geometry })),
  });
}
