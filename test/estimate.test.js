import { describe, it, expect } from 'vitest';
import { estimateStat, estimateResponse, familyTau2, STATS } from '../lib/estimate.js';

// A fold row carrying a measured bluff EV `m` (fraction of pot) over `n` hands,
// with a per-hand standard deviation `sd`, so its SE is sd / √n.
function bluffRow(metric, value, m, n, sd = 1, fold = 0.5) {
  return {
    metric, value, action: 'F', opps: n, hits: Math.round(n * fold),
    bluffVev: m, bluffVevPct: m, ciBluffEvN: n, ciBluffEvSumSqPct: n * (m * m + sd * sd),
    freqs: { F: fold, C: 1 - fold, R: 0 },
  };
}
const overall = (m = 0.15, n = 10000) => bluffRow('Overall', 'Overall', m, n);
const spec = STATS.bluffEV;

describe('estimateStat', () => {
  it('with no layers returns Overall and its standard error', () => {
    const e = estimateStat({ rows: [overall()], spec });
    expect(e.value).toBeCloseTo(0.15, 6);
    expect(e.se).toBeCloseTo(1 / Math.sqrt(10000), 6);
    expect(e.lo).toBeLessThan(e.value);
    expect(e.hi).toBeGreaterThan(e.value);
  });

  it('returns null without an Overall value', () => {
    expect(estimateStat({ rows: [], spec })).toBeNull();
    expect(estimateStat({ rows: null, spec })).toBeNull();
  });

  it('lets a large, precise texture move the estimate but a tiny noisy one barely', () => {
    // A family whose rows genuinely differ, so τ² > 0.
    const family = [
      bluffRow('Texture', 'Flop A high', -0.10, 3000),
      bluffRow('Texture', 'Flop K high', 0.25, 3000),
      bluffRow('Texture', 'Flop Low', 0.30, 3000),
      bluffRow('Texture', 'Flop 9 high', -0.30, 20),     // tiny, wild
    ];
    const rows = [overall(), ...family];
    const big = estimateStat({ rows, spec, textures: ['Flop A high'] });
    const tiny = estimateStat({ rows, spec, textures: ['Flop 9 high'] });
    expect(big.value).toBeLessThan(0.0);                    // pulled most of the way to −0.10
    expect(Math.abs(tiny.value - 0.15)).toBeLessThan(Math.abs(big.value - 0.15));
    expect(tiny.parts[0].rows[0].k).toBeLessThan(big.parts[0].rows[0].k);
  });

  it('ignores texture deviations when the family shows no real spread', () => {
    const family = ['Flop A high', 'Flop K high', 'Flop Low'].map(l => bluffRow('Texture', l, 0.15, 2000));
    const e = estimateStat({ rows: [overall(), ...family], spec, textures: ['Flop A high'] });
    expect(e.value).toBeCloseTo(0.15, 6);
  });

  it('uses the bet size in play and the path beyond it', () => {
    const sizes = [
      bluffRow('River Bet Size', '33%', 0.08, 2000),
      bluffRow('River Bet Size', '75%', 0.25, 2000),
      bluffRow('River Bet Size', '50%', 0.15, 2000),
    ];
    const seqs = [
      bluffRow('Size Sequence', 'S-X-L', 0.35, 1500),
      bluffRow('Size Sequence', 'M-X-L', 0.15, 1500),
      bluffRow('Size Sequence', 'S-X-S', 0.05, 1500),
    ];
    const rows = [overall(), ...sizes, ...seqs];
    const none = estimateStat({ rows, spec, sizeMetric: 'River Bet Size' });
    const at75 = estimateStat({ rows, spec, sizeMetric: 'River Bet Size', size: 75 });
    const path = estimateStat({ rows, spec, sizeMetric: 'River Bet Size', size: 75, seqLabel: 'S-X-L' });
    expect(none.value).toBeCloseTo(0.15, 6);
    expect(at75.value).toBeGreaterThan(0.2);
    expect(path.parts.map(p => p.kind)).toEqual(['size', 'path']);
    expect(path.value).toBeGreaterThan(at75.value);
  });

  it('keeps most of a clear outlier even when the rest of its family is ordinary', () => {
    // Many rows at Overall, one 300-hand row ~3 SE above it (SE = 1/√300 ≈ 0.058).
    const family = Array.from({ length: 20 }, (_, i) => bluffRow('Texture', `River t${i}`, 0.15, 2000));
    family.push(bluffRow('Texture', 'River Overcard (not Ace)', 0.32, 300));
    const e = estimateStat({ rows: [overall(), ...family], spec, textures: ['River Overcard (not Ace)'] });
    expect(familyTau2(family, spec)).toBe(0);                 // measured spread collapses…
    expect(e.value - 0.15).toBeGreaterThan(0.7 * 0.17);      // …but ≥70% of the +17% survives
  });

  it('does not trust a tiny row whose few hands landed the same', () => {
    const tiny = { ...bluffRow('Texture', 'Flop Ace Paired', 1.0, 2), ciBluffEvSumSqPct: 2 }; // zero variance
    const family = [
      bluffRow('Texture', 'Flop A high', 0.10, 3000),
      bluffRow('Texture', 'Flop K high', 0.20, 3000),
      tiny,
    ];
    const e = estimateStat({ rows: [overall(), ...family], spec, textures: ['Flop Ace Paired'] });
    expect(Math.abs(e.value - 0.15)).toBeLessThan(0.05);
  });

  it('lets the narrowest matched row lead over a broad one it sits inside', () => {
    const family = [
      bluffRow('Texture', 'River unpaired', 0.20, 4000),         // 40% of hands, +5%
      bluffRow('Texture', 'River Overcard (not Ace)', 0.35, 1000), // 10% of hands, +20%
      bluffRow('Texture', 'River Pairs', 0.10, 3000),
    ];
    const e = estimateStat({ rows: [overall()], spec, textures: [] });
    const both = estimateStat({ rows: [overall(), ...family], spec, textures: ['River unpaired', 'River Overcard (not Ace)'] });
    const river = both.parts[0];
    const narrow = river.rows.find(r => r.label.startsWith('River Overcard'));
    expect(narrow.weight).toBeGreaterThan(0.6);
    expect(both.value - e.value).toBeGreaterThan(0.12);
  });

  it('widens the interval as layers add uncertainty', () => {
    const family = [
      bluffRow('Texture', 'Flop A high', -0.10, 500),
      bluffRow('Texture', 'Flop K high', 0.30, 500),
      bluffRow('Texture', 'Flop Low', 0.25, 500),
    ];
    const rows = [overall(), ...family];
    const base = estimateStat({ rows, spec });
    const board = estimateStat({ rows, spec, textures: ['Flop A high'] });
    expect(board.se).toBeGreaterThan(base.se);
  });
});

describe('familyTau2', () => {
  it('is zero for rows that agree within noise and positive for rows that differ', () => {
    const same = [0.15, 0.151, 0.149].map((m, i) => bluffRow('Texture', `t${i}`, m, 1000));
    const diff = [0.0, 0.15, 0.30].map((m, i) => bluffRow('Texture', `t${i}`, m, 1000));
    expect(familyTau2(same, spec)).toBe(0);
    expect(familyTau2(diff, spec)).toBeGreaterThan(0.01);
  });
});

describe('estimateResponse', () => {
  it('returns fold, call and raise that sum to 1', () => {
    const r = estimateResponse({ rows: [overall()] });
    const total = r.fold.value + r.call.value + (r.raise?.value ?? 0);
    expect(total).toBeCloseTo(1, 6);
    expect(r.fold.value).toBeCloseTo(0.5, 6);
  });
});
