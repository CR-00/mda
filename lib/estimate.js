// Board- and size-specific estimates for one node, with standard errors.
//
// The snap export gives, for a node, an Overall row plus overlapping breakdowns:
// one row per board texture (flop, turn and river families) and one per bet
// size and per size sequence. No row is "this exact board at this exact size",
// so the estimate is built up from Overall:
//
//   estimate = Overall + Σ texture-family deviation (one per street) + sizing deviation
//
// Each row's deviation from its parent is shrunk by empirical Bayes,
//   k = τ² / (τ² + SE²),
// where SE is that row's own standard error and τ² is how much rows of that
// family genuinely differ (estimated from all of them, net of sampling noise).
// Big precise rows move the estimate almost fully; small noisy ones barely do.
//
// Rows within one texture family overlap (Ace-high and Double Broadway share
// hands), so their shrunk deviations are averaged, not summed. Each row is
// weighted by its total uncertainty about *this board*: its posterior variance
// plus a coverage gap τ²·(n / n_overall), since a row covering most hands says
// little about any one board. Families (flop, turn, river, sizing) are treated
// as additive main effects; interactions between them are not modelled.
//
// Sizing is a chain: the exact size row's deviation from Overall, then the size
// sequence's deviation from that size row, shrunk by the spread that paths show
// beyond size alone.
//
// All values are on the stat's own scale (EV as a fraction of the pot, and
// frequencies as fractions). The result carries `se` and a 95% interval.

import { responseSplit } from './adaptData';

const Z95 = 1.96;
const MIN_SE = 1e-6;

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

function point(spec, r) {
  if (!r) return null;
  const x = spec.value(r), s = spec.se(r);
  if (x == null || !Number.isFinite(x) || s == null || !Number.isFinite(s)) return null;
  return { x, s: Math.max(s, MIN_SE), n: r.opps ?? 0 };
}

// Spread of true effects in a family (τ²), by the DerSimonian–Laird estimator
// used in random-effects meta-analysis: precision-weighted, so a few tiny,
// noisy rows can't swamp it. Needs at least three rows.
export function familyTau2(pool, spec) {
  const pts = pool.map(r => point(spec, r)).filter(Boolean);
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
function familyDeviation(matched, pool, spec, base, baseN) {
  const tau2 = familyTau2(pool, spec);
  const rows = [];
  let sw = 0, swd = 0;
  for (const r of matched) {
    const p = point(spec, r);
    if (!p) continue;
    const v = p.s ** 2;
    const k = tau2 > 0 ? tau2 / (tau2 + v) : 0;
    const shrunk = k * (p.x - base);
    const coverage = baseN > 0 ? Math.min(1, p.n / baseN) : 1;
    const t = k * v + tau2 * coverage;
    rows.push({ label: (r.value ?? '').trim(), n: p.n, x: p.x, se: p.s, k, shrunk, t });
    if (t > 0) { sw += 1 / t; swd += shrunk / t; }
  }
  if (!rows.length || tau2 === 0 || sw === 0) return { dev: 0, variance: 0, tau2, rows };
  for (const row of rows) row.weight = row.t > 0 ? (1 / row.t) / sw : 0;
  return { dev: swd / sw, variance: 1 / sw, tau2, rows };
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
  let value = base, variance = b.s ** 2;
  const parts = [];

  // Texture families, one per street.
  const texRows = rows.filter(r => r.metric === 'Texture');
  const wanted = new Set(textures);
  for (const street of ['Flop', 'Turn', 'River']) {
    const pool = texRows.filter(r => (r.value ?? '').startsWith(street + ' '));
    const matched = pool.filter(r => wanted.has(r.value));
    if (!matched.length) continue;
    const fam = familyDeviation(matched, pool, spec, base, baseN);
    value += fam.dev;
    variance += fam.variance;
    parts.push({ kind: 'texture', label: street, dev: fam.dev, se: Math.sqrt(fam.variance), rows: fam.rows });
  }

  // Sizing chain: exact size, then the path beyond it.
  const sizePool = sizeMetric ? rows.filter(r => r.metric === sizeMetric && r.value !== 'Overall') : [];
  const seqPool = rows.filter(r => r.metric === 'Size Sequence' && r.value !== 'Overall');
  const tauSize = familyTau2(sizePool, spec);
  const tauSeq = familyTau2(seqPool, spec);
  let parent = base;

  const sizeRow = size ? sizePool.find(r => Math.round(parseFloat(r.value)) === size) : null;
  const ps = point(spec, sizeRow);
  if (ps) {
    const k = tauSize > 0 ? tauSize / (tauSize + ps.s ** 2) : 0;
    const dev = k * (ps.x - parent);
    value += dev;
    variance += k * ps.s ** 2;
    parts.push({ kind: 'size', label: `${size}%`, dev, se: Math.sqrt(k) * ps.s, rows: [{ label: `${size}%`, n: ps.n, x: ps.x, se: ps.s, k }] });
    parent = ps.x;
  }

  const seqRow = seqLabel ? seqPool.find(r => (r.value ?? '').trim() === seqLabel) : null;
  const pq = point(spec, seqRow);
  if (pq) {
    // With a size row already applied, only the spread paths show beyond size counts.
    const tau = ps ? Math.max(0, tauSeq - tauSize) : tauSeq;
    const k = tau > 0 ? tau / (tau + pq.s ** 2) : 0;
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
