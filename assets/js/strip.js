// The route profile: ground height along the line, angle points above it, and
// every crossed parcel below it, all on one chainage axis.
import { STATUS, km, num, statusOf, isCrossed } from './data.js';

const NS = 'http://www.w3.org/2000/svg';
const PAD = { left: 44, right: 16, top: 24, bottom: 20 };
const BAND = 11;
const Y_MAX = 240;

export function createStrip(host, data, state, { onHover, onPick }) {
  const { points, totalKm, weruKm } = data.profile;
  let geom = null;
  let at = null;

  const el = (tag, attrs, parent, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    parent?.append(n);
    return n;
  };

  const sample = (k) => {
    const i = Math.min(points.length - 2, Math.max(0, Math.floor(k / 0.1)));
    const [a, b] = [points[i], points[i + 1]];
    const t = Math.min(1, Math.max(0, (k - a[0]) / (b[0] - a[0])));
    const mix = (j) => a[j] + (b[j] - a[j]) * t;
    return { elev: mix(1), at: [mix(2), mix(3)] };
  };
  // Prefer the narrowest parcel at a point, so slivers inside large blocks stay reachable.
  const parcelAt = (k) => data.parcels
    .filter((p) => isCrossed(p, state.width) && p.k0 <= k && p.k1 >= k)
    .sort((a, b) => a.k1 - a.k0 - (b.k1 - b.k0))[0];

  const tip = document.createElement('div');
  tip.className = 'strip-tip';
  tip.hidden = true;

  function draw() {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w < 80 || h < 60) return;
    host.textContent = '';
    const svg = el('svg', { width: w, height: h, tabindex: 0, role: 'slider', 'aria-label': 'Position along the line', 'aria-valuemin': 0, 'aria-valuemax': totalKm.toFixed(1), 'aria-valuenow': 0 }, host);
    host.append(tip);
    const x = (k) => PAD.left + (k / totalKm) * (w - PAD.left - PAD.right);
    const floor = h - PAD.bottom - BAND - 6;
    const y = (m) => floor - (m / Y_MAX) * (floor - PAD.top);
    geom = { svg, w, x, y, floor };

    for (const m of [0, 100, 200]) {
      el('line', { x1: PAD.left, x2: w - PAD.right, y1: y(m), y2: y(m), class: 'grid' }, svg);
      el('text', { x: PAD.left - 7, y: y(m) + 4, class: 'tick end' }, svg, m === 200 ? '200 m' : m);
    }
    const every = w < 560 ? 20 : 10;
    for (let k = 0; k <= totalKm; k += every) el('text', { x: x(k), y: h - 5, class: 'tick mid' }, svg, k === 0 ? 'km 0' : k);

    const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('');
    el('path', { d: `${path}L${x(totalKm)} ${y(0)}L${x(0)} ${y(0)}Z`, class: 'ground' }, svg);
    el('path', { d: path, class: 'ground-line' }, svg);

    // Angle points: every tick, but only the labels that fit.
    let free = -Infinity;
    const named = { 'TT-MALIN': 'Malindi', 'TT-KILIF': 'Kilifi' };
    const kilifi = x(totalKm) - 40;
    for (const t of data.towers) {
      const tx = x(t.km);
      el('line', { x1: tx, x2: tx, y1: PAD.top - 5, y2: y(t.elev), class: 'tower' }, svg);
      const isEnd = t.tid === 'TT-KILIF';
      const text = t.tid === 'TT1' ? 'Weru' : named[t.tid] ?? t.tid;
      const width = text.length * 6.6;
      if (Math.abs(t.km - weruKm) < 0.7 && t.tid !== 'TT1') continue;
      const left = isEnd ? tx - width : t.tid === 'TT-MALIN' ? tx : tx - width / 2;
      if (!isEnd && (left < free || left + width > kilifi)) continue;
      el('text', { x: isEnd ? tx : t.tid === 'TT-MALIN' ? tx : tx, y: PAD.top - 9, class: `tower-name ${isEnd ? 'end' : t.tid === 'TT-MALIN' ? '' : 'mid'} ${named[t.tid] || t.tid === 'TT1' ? 'strong' : ''}` }, svg, text);
      free = left + width + 8;
    }

    const bandY = floor + 5;
    for (const status of ['crossed', 'valued']) {
      const d = data.parcels.filter((p) => isCrossed(p, state.width) && statusOf(p, state.width) === status)
        .map((p) => { const a = x(p.k0); return `M${a.toFixed(1)} ${bandY}h${Math.max(1, x(p.k1) - a - 0.6).toFixed(1)}v${BAND}H${a.toFixed(1)}z`; }).join('');
      el('path', { d, class: `band ${status}` }, svg);
    }
    const sel = data.parcels[state.parcel];
    if (sel && isCrossed(sel, state.width)) el('rect', { x: x(sel.k0) - 2, y: bandY - 3, width: Math.max(3, x(sel.k1) - x(sel.k0)) + 3, height: BAND + 6, rx: 2, class: 'band-sel' }, svg);

    geom.cross = el('g', { class: 'cross', visibility: 'hidden' }, svg);
    geom.vline = el('line', { y1: PAD.top - 5, y2: bandY + BAND }, geom.cross);
    geom.dot = el('circle', { r: 4.5 }, geom.cross);

    svg.addEventListener('pointermove', (e) => show(kmAt(e)));
    svg.addEventListener('pointerleave', () => { if (document.activeElement !== svg) hide(); });
    svg.addEventListener('blur', hide);
    svg.addEventListener('focus', () => { if (svg.matches(':focus-visible')) show(at ?? 0); });
    svg.addEventListener('click', (e) => pick(kmAt(e)));
    svg.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 0.2, ArrowLeft: -0.2, PageUp: 5, PageDown: -5 }[e.key];
      if (step) show((at ?? 0) + step);
      else if (e.key === 'Home') show(0);
      else if (e.key === 'End') show(totalKm);
      else if (e.key === 'Enter') pick(at ?? 0);
      else return;
      e.preventDefault();
    });
  }
  const kmAt = (e) => {
    const box = geom.svg.getBoundingClientRect();
    return ((e.clientX - box.left - PAD.left) / (geom.w - PAD.left - PAD.right)) * totalKm;
  };
  const pick = (k) => { const c = Math.min(totalKm, Math.max(0, k)); onPick({ km: c, at: sample(c).at, parcel: parcelAt(c) }); };

  function show(k) {
    at = Math.min(totalKm, Math.max(0, k));
    const s = sample(at);
    const p = parcelAt(at);
    const px = geom.x(at);
    geom.cross.setAttribute('visibility', 'visible');
    geom.vline.setAttribute('x1', px); geom.vline.setAttribute('x2', px);
    geom.dot.setAttribute('cx', px); geom.dot.setAttribute('cy', geom.y(s.elev));
    const text = `Ground ${num(s.elev)} m`;
    geom.svg.setAttribute('aria-valuenow', at.toFixed(1));
    geom.svg.setAttribute('aria-valuetext', `${km(at)}, ${text}${p ? `, parcel ${p.pid}` : ''}`);
    tip.innerHTML = '<b></b><span></span><span></span>';
    tip.children[0].textContent = km(at);
    tip.children[1].textContent = text;
    tip.children[2].textContent = p ? p.pid : 'No parcel mapped';
    if (p) tip.title = STATUS[statusOf(p, state.width)];
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = `${px + 12 + tw > geom.w ? px - tw - 12 : px + 12}px`;
    onHover(s.at);
  }
  function hide() {
    tip.hidden = true;
    geom?.cross.setAttribute('visibility', 'hidden');
    onHover(null);
  }

  new ResizeObserver(draw).observe(host);
  return { draw };
}
