// Board- and size-specific estimates for one node, with standard errors.
//
// The snap export gives, for a node, an Overall row plus overlapping breakdowns:
// one row per board texture (flop, turn and river families) and one per bet
// size and per size sequence. No row is "this exact board at this exact size",
// so the estimate is built up from Overall:
//
//   estimate = Overall + Σ texture-family deviation (one per street) + sizing deviation
//
// Each row's deviation from its parent is shrunk toward 0, keeping the larger of
//   k = τ² / (τ² + SE²)      (empirical Bayes)
//   k = 1 − 2 / z²           (z = deviation / SE; rows of MIN_OUTLIER_N+ hands)
// τ² is how much rows of that family genuinely differ, estimated from all of
// them net of sampling noise and never below TAU_MIN². The first term lets big
// precise rows move the estimate almost fully and keeps small noisy ones near 0.
// The second stops a clear outlier being halved just because most rows in its
// family are ordinary: a row 3 SE out keeps ~78% of its deviation, 4 SE ~88%.
//
// Rows within one texture family overlap (River unpaired contains most River
// overcard boards), so their shrunk deviations are averaged, not summed. A row's
// weight is the share of its evidence kept (k) over its noise about *this
// board*: sampling variance plus a coverage gap τ²·c/(1−c), c = n / n_overall,
// since a row covering most hands says little about any one board. Weights are
// then scaled by c_min / c, so the narrowest matched row leads and broad rows,
// which largely repeat the narrower rows inside them, count less. A row shrunk
// to nothing (k ≈ 0) gets no weight, so it can't drag a real signal to 0.
// Families (flop, turn, river, sizing) are treated as additive main effects;
// interactions between them are not modelled.
//
// Sizing is a chain: the exact size row's deviation from Overall, then the size
// sequence's deviation from that size row, shrunk by the spread that paths show
// beyond size alone.
//
// Row standard errors are floored at half the Overall per-hand spread / √n, so
// a 2-hand row whose hands happened to land the same can't claim certainty.
//
// All values are on the stat's own scale (EV as a fraction of the pot, and
// frequencies as fractions). The result carries `se` and a 95% interval.

import { responseSplit } from './adaptData';

const Z95 = 1.96;
const MIN_SE = 1e-6;
// Smallest spread assumed between rows of a family (stat scale: 2% of the pot,
// or 2 percentage points). Overlapping rows can make the measured spread come out
// as 0, which would otherwise discard every texture on that street.
export const TAU_MIN = 0.02;
// Coverage is capped so a row covering (nearly) every hand gets a large but
// finite gap rather than dividing by zero.
const MAX_COVERAGE = 0.95;
// A row needs this many hands before it can count as a clear outlier: below it,
// its own standard error is too rough to trust a large z.
const MIN_OUTLIER_N = 50;

// ── Per-row stat readers: value and standard error ───────────────────────────

// Bluff EV: snap's measured mean payoff of a zero-equity bet, as a fraction of
// the pre-bet pot, with the per-hand sum of squares for its standard error.
function bluffEvSe(r) {
  const n = r.ciBluffEvN, ss = r.ciBluffEvSumSqPct, m = r.bluffVevPct;
  if (!(n > 1) || ss == null || m == null) return null;
  return Math.sqrt(Math.max(ss / n - m * m, 0) / n);
}

// Call EV of a pure bluff-catcher. It rests on the bettor's hands at showdown,
// so its sample is the showdown count. With bluff share b and size s (fraction
// of pot), EV = b(1+s) − (1−b)s, so SE(EV) = (1+2s)·SE(b).
function callEvSe(r) {
  const s = r.pctPot ?? 0, cv = r.catchVevPct, n = r.showdownCount;
  if (cv == null || !(n > 0)) return null;
  const b = Math.min(Math.max((cv + s) / (1 + 2 * s), 0.02), 0.98);
  return (1 + 2 * s) * Math.sqrt(b * (1 - b) / n);
}

function freqStat(key) {
  return {
    value: r => responseSplit(r)?.[key] ?? null,
    se: r => {
      const sp = responseSplit(r);
      if (!sp || !(sp.n > 0)) return null;
      const p = Math.min(Math.max(sp[key], 0.005), 0.995);
      return Math.sqrt(p * (1 - p) / sp.n);
    },
  };
}

export const STATS = {
  bluffEV: { value: r => r.bluffVevPct ?? null, se: bluffEvSe },
  callEV: { value: r => r.catchVevPct ?? null, se: callEvSe },
  fold: freqStat('bf'),
  call: freqStat('bc'),
  raise: freqStat('br'),
};

// ── Core ─────────────────────────────────────────────────────────────────────

// sdHand: the Overall row's per-hand spread; a row's SE is kept ≥ ½·sdHand/√n.
function point(spec, r, sdHand = 0) {
  if (!r) return null;
  const x = spec.value(r), s = spec.se(r);
  if (x == null || !Number.isFinite(x) || s == null || !Number.isFinite(s)) return null;
  const n = r.opps ?? 0;
  const floor = sdHand > 0 ? 0.5 * sdHand / Math.sqrt(Math.max(n, 1)) : 0;
  return { x, s: Math.max(s, floor, MIN_SE), n };
}

/** Share of a deviation `dev` (standard error `s`, from `n` hands) kept, given family spread τ². */
export function shrinkFactor(dev, s, tau2, n = Infinity) {
  const v = s * s;
  const eb = tau2 > 0 ? tau2 / (tau2 + v) : 0;
  const z2 = v > 0 && n >= MIN_OUTLIER_N ? (dev * dev) / v : 0;
  const strong = z2 > 2 ? 1 - 2 / z2 : 0;
  return Math.max(eb, strong);
}

// Spread of true effects in a family (τ²), by the DerSimonian–Laird estimator
// used in random-effects meta-analysis: precision-weighted, so a few tiny,
// noisy rows can't swamp it. Needs at least three rows.
export function familyTau2(pool, spec, sdHand = 0) {
  const pts = pool.map(r => point(spec, r, sdHand)).filter(Boolean);
  if (pts.length < 3) return 0;
  const w = pts.map(p => 1 / p.s ** 2);
  const sw = w.reduce((a, b) => a + b, 0);
  const sw2 = w.reduce((a, b) => a + b * b, 0);
  const mean = pts.reduce((a, p, i) => a + w[i] * p.x, 0) / sw;
  const q = pts.reduce((a, p, i) => a + w[i] * (p.x - mean) ** 2, 0);
  const c = sw - sw2 / sw;
  return c > 0 ? Math.max(0, (q - (pts.length - 1)) / c) : 0;
}

// One overlapping family (e.g. this street's matched textures) → one deviation.
function familyDeviation(matched, pool, spec, base, baseN, sdHand) {
  const tau2 = Math.max(familyTau2(pool, spec, sdHand), TAU_MIN ** 2);
  const rows = [];
  for (const r of matched) {
    const p = point(spec, r, sdHand);
    if (!p) continue;
    const v = p.s ** 2;
    const k = shrinkFactor(p.x - base, p.s, tau2, p.n);
    const c = baseN > 0 ? Math.min(MAX_COVERAGE, p.n / baseN) : MAX_COVERAGE;
    const gap = tau2 * c / (1 - c);
    rows.push({ label: (r.value ?? '').trim(), n: p.n, x: p.x, se: p.s, k, shrunk: k * (p.x - base), c, v, gap });
  }
  if (!rows.length) return { dev: 0, variance: 0, tau2, rows };
  const cMin = Math.min(...rows.map(r => r.c));
  let sw = 0, swd = 0, swt = 0;
  for (const r of rows) {
    // Evidence kept (k) over noise about this board, scaled down for rows broader
    // than the narrowest matched one.
    r.w = r.k * (cMin / r.c) / (r.v + r.gap);
    sw += r.w; swd += r.w * r.shrunk; swt += r.w * r.w * (r.k * r.v + r.gap);
  }
  if (!(sw > 0)) { rows.forEach(r => { r.weight = 0; }); return { dev: 0, variance: 0, tau2, rows }; }
  for (const r of rows) r.weight = r.w / sw;
  // Variance of the weighted average, treating rows' errors as independent.
  return { dev: swd / sw, variance: swt / (sw * sw), tau2, rows };
}

/**
 * Estimate one stat at a node.
 *
 * rows:      the node file's raw snap rows
 * spec:      a STATS entry
 * textures:  board texture labels (from getBoardTextures), any street
 * sizeMetric, size: the size-row metric and the bet size (% of pot) in play, or 0
 * seqLabel:  the full size-sequence label in play (e.g. "S-X-L"), or null
 *
 * Returns { value, se, lo, hi, base, baseSe, parts } or null without an Overall value.
 */
export function estimateStat({ rows, spec, textures = [], sizeMetric = null, size = 0, seqLabel = null }) {
  if (!Array.isArray(rows)) return null;
  const overall = rows.find(r => r.metric === 'Overall');
  const b = point(spec, overall);
  if (!b) {
    // An export without standard-error fields: show the Overall value as is,
    // with no interval and no layers (shrinkage needs each row's SE).
    const x = overall ? spec.value(overall) : null;
    if (x == null || !Number.isFinite(x)) return null;
    return { value: x, se: null, lo: null, hi: null, base: x, baseSe: null, parts: [] };
  }
  const base = b.x, baseN = b.n;
  const sdHand = b.n > 0 ? b.s * Math.sqrt(b.n) : 0;
  let value = base, variance = b.s ** 2;
  const parts = [];

  // Texture families, one per street.
  const texRows = rows.filter(r => r.metric === 'Texture');
  const wanted = new Set(textures);
  for (const street of ['Flop', 'Turn', 'River']) {
    const pool = texRows.filter(r => (r.value ?? '').startsWith(street + ' '));
    const matched = pool.filter(r => wanted.has(r.value));
    if (!matched.length) continue;
    const fam = familyDeviation(matched, pool, spec, base, baseN, sdHand);
    value += fam.dev;
    variance += fam.variance;
    parts.push({ kind: 'texture', label: street, dev: fam.dev, se: Math.sqrt(fam.variance), rows: fam.rows });
  }

  // Sizing chain: exact size, then the path beyond it.
  const sizePool = sizeMetric ? rows.filter(r => r.metric === sizeMetric && r.value !== 'Overall') : [];
  const seqPool = rows.filter(r => r.metric === 'Size Sequence' && r.value !== 'Overall');
  const tauSize = familyTau2(sizePool, spec, sdHand);
  const tauSeq = familyTau2(seqPool, spec, sdHand);
  let parent = base;

  const sizeRow = size ? sizePool.find(r => Math.round(parseFloat(r.value)) === size) : null;
  const ps = point(spec, sizeRow, sdHand);
  if (ps) {
    const k = shrinkFactor(ps.x - parent, ps.s, tauSize, ps.n);
    const dev = k * (ps.x - parent);
    value += dev;
    variance += k * ps.s ** 2;
    parts.push({ kind: 'size', label: `${size}%`, dev, se: Math.sqrt(k) * ps.s, rows: [{ label: `${size}%`, n: ps.n, x: ps.x, se: ps.s, k }] });
    parent = ps.x;
  }

  const seqRow = seqLabel ? seqPool.find(r => (r.value ?? '').trim() === seqLabel) : null;
  const pq = point(spec, seqRow, sdHand);
  if (pq) {
    // With a size row already applied, only the spread paths show beyond size counts.
    const tau = ps ? Math.max(0, tauSeq - tauSize) : tauSeq;
    const k = shrinkFactor(pq.x - parent, pq.s, tau, pq.n);
    const dev = k * (pq.x - parent);
    value += dev;
    variance += k * pq.s ** 2;
    parts.push({ kind: 'path', label: seqLabel, dev, se: Math.sqrt(k) * pq.s, rows: [{ label: seqLabel, n: pq.n, x: pq.x, se: pq.s, k }] });
  }

  const se = Math.sqrt(variance);
  return { value, se, lo: value - Z95 * se, hi: value + Z95 * se, base, baseSe: b.s, parts };
}

/** The node's fold / call / raise split, each estimated, then renormalised to sum to 1. */
export function estimateResponse(args) {
  const out = {};
  for (const key of ['fold', 'call', 'raise']) out[key] = estimateStat({ ...args, spec: STATS[key] });
  if (!out.fold || !out.call) return null;
  const vals = ['fold', 'call', 'raise'].map(k => Math.max(0, out[k]?.value ?? 0));
  const total = vals.reduce((a, b) => a + b, 0) || 1;
  ['fold', 'call', 'raise'].forEach((k, i) => { if (out[k]) out[k] = { ...out[k], value: vals[i] / total }; });
  return out;
}
