// Turns the source layers in /data into the compact GeoJSON the app loads from
// /assets/data, adding the values the app needs but the source does not hold:
// measured corridor overlap, distance to the centreline, chainage, sub-county,
// a ground profile, and data-quality flags. Source files are never modified.
//
//   npm install && npm run build:data
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as turf from '@turf/turf';
import { PNG } from 'pngjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'assets/data');

// The source layers are scripts of the form `const name = {...}`.
const load = (name) =>
  new Function(`${fs.readFileSync(path.join(ROOT, 'data', `${name}.js`), 'utf8')}\nreturn ${name};`)();

const round = (n, d) => (n == null ? null : Number(n.toFixed(d)));
const roundCoords = (c, d) => (typeof c[0] === 'number' ? c.slice(0, 2).map((n) => round(n, d)) : c.map((x) => roundCoords(x, d)));
const write = (name, value) => {
  const file = path.join(OUT, name);
  fs.writeFileSync(file, JSON.stringify(value));
  console.log(`${name}: ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
};
const collection = (features) => ({ type: 'FeatureCollection', features });

const parcels = load('landparcels2').features;
const corridors = load('wayleavetrace').features;
const lines = load('centerline').features;
const towers = load('towers').features;
const subcounties = load('kilifi').features;

const lengths = lines.map((l) => turf.length(l));
// Chainage runs Malindi -> Weru -> Kilifi, so line 2 starts where line 1 ends.
const offsets = [0, lengths[0]];
const totalKm = lengths[0] + lengths[1];

const chainageAt = (point, i) => offsets[i] + turf.nearestPointOnLine(lines[i], point).properties.location;

/** Shortest distance in metres from a parcel to a line; 0 when they cross. */
function distanceToLine(parcel, line) {
  if (turf.booleanIntersects(parcel, line)) return 0;
  let best = Infinity;
  turf.coordEach(parcel, (c) => {
    best = Math.min(best, turf.pointToLineDistance(c, line, { units: 'meters' }));
  });
  for (const edge of turf.flatten(turf.polygonToLine(parcel)).features) {
    turf.coordEach(line, (c) => {
      best = Math.min(best, turf.pointToLineDistance(c, edge, { units: 'meters' }));
    });
  }
  return best;
}

// Registration section = the parcel ID without its number, with the spacing and
// typing variants in the source merged.
function sectionOf(id) {
  const section = id.replace(/\/?[^/]*$/, '').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim();
  if (section === 'anda/Madunguni A') return 'Ganda/Madunguni A';
  return section || 'No section recorded';
}

const parcelFeatures = parcels.map((f, i) => {
  const p = f.properties;
  const drawn = turf.area(f) / 1e4;
  const overlaps = corridors.map((c) => turf.intersect(turf.featureCollection([f, c])));
  const areas = overlaps.map((o) => (o ? turf.area(o) / 1e4 : 0));
  const overlap = areas[0] + areas[1];
  const dists = lines.map((l) => distanceToLine(f, l));
  const inCorridor = overlap > 0;
  const main = inCorridor ? (areas[1] > areas[0] ? 1 : 0) : dists[1] < dists[0] ? 1 : 0;

  let k0;
  let k1;
  if (inCorridor) {
    const ks = turf.coordAll(overlaps[main]).map((c) => chainageAt(c, main));
    k0 = Math.min(...ks);
    k1 = Math.max(...ks);
  } else {
    k0 = k1 = chainageAt(turf.centroid(f), main);
  }

  const flags = [];
  if (p.regarea != null && p.regarea <= 0) flags.push('negative-area');
  else if (p.regarea != null && Math.abs(p.regarea - drawn) / drawn > 0.1) flags.push('area-mismatch');
  if (p.tracearea > 0 && !inCorridor) flags.push('outside-corridor');
  if (p.valuationamount === 0) flags.push('zero-valuation');

  const label = turf.pointOnFeature(f).geometry.coordinates;
  const sub = subcounties.find((s) => turf.booleanPointInPolygon(label, s));
  return {
    type: 'Feature',
    id: i,
    properties: {
      i,
      pid: p.parcelid.trim(),
      sec: sectionOf(p.parcelid),
      sub: sub ? sub.properties.AREA_NAME.replace(/\w+/g, (w) => w[0] + w.slice(1).toLowerCase()) : null,
      st: p.valuationamount > 0 ? 'valued' : inCorridor ? 'crossed' : 'clear',
      reg: p.regarea,
      trace: p.tracearea,
      val: p.valuationamount,
      area: round(drawn, 3),
      over: round(overlap, 4),
      in: inCorridor ? 1 : 0,
      d: round(Math.min(...dists), 1),
      k0: round(k0, 3),
      k1: round(k1, 3),
      flags: flags.join(','),
      bbox: turf.bbox(f).map((n) => round(n, 5)).join(','),
      at: label.map((n) => round(n, 6)).join(','),
    },
    geometry: { type: f.geometry.type, coordinates: roundCoords(f.geometry.coordinates, 6) },
  };
});

// Ground profile from the public Terrain Tiles dataset on AWS (terrarium encoding).
const Z = 12;
const tileCache = new Map();
async function tile(x, y) {
  const key = `${x}/${y}`;
  if (!tileCache.has(key)) {
    const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${key}.png`);
    if (!res.ok) throw new Error(`Terrain tile ${key}: HTTP ${res.status}`);
    tileCache.set(key, PNG.sync.read(Buffer.from(await res.arrayBuffer())));
  }
  return tileCache.get(key);
}
async function elevation([lng, lat]) {
  const n = 256 * 2 ** Z;
  const s = Math.sin((lat * Math.PI) / 180);
  const px = ((lng + 180) / 360) * n - 0.5;
  const py = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - 0.5;
  const at = async (x, y) => {
    const t = await tile(Math.floor(x / 256), Math.floor(y / 256));
    const o = ((y % 256) * 256 + (x % 256)) * 4;
    return t.data[o] * 256 + t.data[o + 1] + t.data[o + 2] / 256 - 32768;
  };
  const [x, y] = [Math.floor(px), Math.floor(py)];
  const [fx, fy] = [px - x, py - y];
  const top = (await at(x, y)) * (1 - fx) + (await at(x + 1, y)) * fx;
  const bottom = (await at(x, y + 1)) * (1 - fx) + (await at(x + 1, y + 1)) * fx;
  return top * (1 - fy) + bottom * fy;
}
const pointAt = (km) =>
  (km <= lengths[0] ? turf.along(lines[0], km) : turf.along(lines[1], km - lengths[0])).geometry.coordinates;

const STEP = 0.1;
const profile = [];
for (let i = 0; i * STEP < totalKm; i++) {
  const c = pointAt(i * STEP);
  profile.push([round(i * STEP, 1), round(await elevation(c), 1), ...c.map((n) => round(n, 6))]);
}
const end = pointAt(totalKm);
profile.push([round(totalKm, 3), round(await elevation(end), 1), ...end.map((n) => round(n, 6))]);

const parcelIds = new Set(parcelFeatures.map((f) => f.properties.pid));
const towerFeatures = [];
for (const [i, f] of towers.entries()) {
  const p = f.properties;
  const c = f.geometry.coordinates;
  const line = turf.pointToLineDistance(c, lines[0]) <= turf.pointToLineDistance(c, lines[1]) ? 0 : 1;
  towerFeatures.push({
    type: 'Feature',
    id: i,
    properties: {
      i,
      tid: p.towerid,
      type: p.type,
      span: p.forwardspan,
      h: p.height,
      pid: parcelIds.has(p.parcelid) ? p.parcelid : null,
      pidText: p.parcelid,
      km: round(chainageAt(c, line), 3),
      elev: round(await elevation(c), 1),
    },
    geometry: { type: 'Point', coordinates: roundCoords(c, 6) },
  });
}
towerFeatures.sort((a, b) => a.properties.km - b.properties.km);

fs.mkdirSync(OUT, { recursive: true });
write('parcels.geojson', collection(parcelFeatures));
write('towers.geojson', collection(towerFeatures));
write('centerline.geojson', collection(lines.map((f) => ({ type: 'Feature', properties: { voltage: f.properties.voltage }, geometry: { type: 'LineString', coordinates: roundCoords(f.geometry.coordinates, 6) } }))));
write('subcounties.geojson', collection(subcounties.map((f) => ({
  type: 'Feature',
  properties: {
    name: f.properties.AREA_NAME.replace(/\w+/g, (w) => w[0] + w.slice(1).toLowerCase()),
    at: turf.pointOnFeature(f).geometry.coordinates.map((n) => round(n, 5)).join(','),
  },
  geometry: { type: f.geometry.type, coordinates: roundCoords(f.geometry.coordinates, 5) },
}))));
write('profile.json', { totalKm: round(totalKm, 3), weruKm: round(lengths[0], 3), points: profile });

const count = (fn) => parcelFeatures.filter((f) => fn(f.properties)).length;
console.log({
  parcels: parcelFeatures.length,
  crossed: count((p) => p.in),
  within20m: count((p) => p.d <= 20),
  valued: count((p) => p.st === 'valued'),
  valuedOutside: count((p) => p.st === 'valued' && !p.in),
  flagged: count((p) => p.flags),
  overlapHa: round(parcelFeatures.reduce((s, f) => s + f.properties.over, 0), 1),
  noSubcounty: count((p) => !p.sub),
  elev: [Math.min(...profile.map((p) => p[1])), Math.max(...profile.map((p) => p[1]))],
});
