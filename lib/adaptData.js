function normalizeNext(nextActions) {
  if (!nextActions) return { bf: 0.6, bc: 0.35, br: 0.05, hasBR: false };
  // Response keys are always length 2 — BF/BC/BR (vs bet) or RF/RC/RR (vs raise).
  // snap exports also include compound keys like 'B-F', 'B-X' that track the
  // response followed by a downstream action; those must be ignored or the
  // suffix-match below picks 'B-F' instead of 'BF' and reports wildly wrong
  // fold/call/raise frequencies.
  const responseKeys = Object.keys(nextActions).filter(k => k.length === 2);
  const foldKey  = responseKeys.find(k => k.endsWith('F'));
  const callKey  = responseKeys.find(k => k.endsWith('C'));
  const raiseKey = responseKeys.find(k => k !== foldKey && k !== callKey);
  const bf = foldKey  ? nextActions[foldKey]  : 0;
  const bc = callKey  ? nextActions[callKey]  : 0;
  const br = raiseKey ? nextActions[raiseKey] : 0;
  const total = bf + bc + br || 1;
  return {
    bf: bf / total,
    bc: bc / total,
    br: br / total,
    hasBR: br > 0,
  };
}

// A fold row's `freqs` is the responder's split vs the bet ({F, C, R}). F is
// exactly hits/opps (what snap shows as fold%); C and R come from different
// denominators and can overshoot, so keep F and share the rest pro rata.
function foldRowNext(freqs) {
  const f = Math.min(Math.max(freqs.F ?? 0, 0), 1);
  const c = freqs.C ?? 0, r = freqs.R ?? 0;
  const rest = c + r;
  const bc = rest > 0 ? (1 - f) * c / rest : 1 - f;
  const br = rest > 0 ? (1 - f) * r / rest : 0;
  return { bf: f, bc, br, hasBR: br > 0 };
}

// The responder's fold / call / raise split on a raw row, with the number of
// decisions behind it (for standard errors). Fold rows carry it in `freqs`;
// other rows in `nextActions` counts. Null when the row has neither.
export function responseSplit(row) {
  if (!row) return null;
  if (row.action === 'F' && row.bluffVev != null && row.freqs) {
    return { ...foldRowNext(row.freqs), n: row.opps ?? 0 };
  }
  if (!row.nextActions) return null;
  const n = Object.keys(row.nextActions)
    .filter(k => k.length === 2)
    .reduce((a, k) => a + row.nextActions[k], 0);
  if (!n) return null;
  return { ...normalizeNext(row.nextActions), n };
}

function adaptRow(row) {
  const sizeRatio = row.pctPot ?? 0;
  const isFoldRow = row.action === 'F' && row.bluffVev != null;
  const next = isFoldRow && row.freqs ? foldRowNext(row.freqs) : normalizeNext(row.nextActions);
  const callEV = (row.catchVevPct ?? 0) * (row.pot ?? 0);
  // Fold rows carry snap's own bluff EV: bluffVev in BB, bluffVevPct as a
  // fraction of the pot *before* the bet. A fold row's `pot` already includes
  // the bet, so derive the pre-bet pot from the pair for pot-relative display.
  const bluffEV = isFoldRow
    ? row.bluffVev
    : (next.bf - next.bc * sizeRatio) * (row.pot ?? 0);
  const bluffEVPct = isFoldRow ? (row.bluffVevPct ?? null) : null;
  const potSize = isFoldRow
    ? (bluffEVPct ? row.bluffVev / bluffEVPct : (row.pot ?? 0) / (1 + sizeRatio))
    : (row.pot ?? 0);
  return {
    label: (row.value ?? row.metric ?? '').trim(),
    sample: row.hits ?? 0,
    ofN: row.opps ?? 0,
    freq: row.freq ?? 0,
    bluffPct: row.bluff ?? 0,
    bluffEV,
    bluffEVPct,
    avgSize: sizeRatio * 100,
    potSize,
    next,
    callEV,
    sizeRatio,
  };
}

// Returns { overall, rows } for the bet-size or texture table.
// Prefers a value='Overall' row within metricKey over the global metric='Overall' row,
// so e.g. 'Vs. Raise Size' can supply its own aggregate stats.
export function adaptTableData(rawRows, metricKey) {
  const metricRows = rawRows.filter(r => r.metric === metricKey);
  const metricOverall = metricRows.find(r => r.value === 'Overall');
  const globalOverall = rawRows.find(r => r.metric === 'Overall');
  const overall = metricOverall || globalOverall;
  const rows = metricRows.filter(r => r.value !== 'Overall');
  if (!overall) return null;
  return {
    overall: adaptRow(overall),
    rows: rows.map(adaptRow),
  };
}
