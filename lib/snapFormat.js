// Snap MDA exports `data` (and `compareData`) either as an array of row objects
// (legacy) or column-oriented as { n, cols: { field: [v0, v1, ...] } }. The app
// works on rows, so convert columnar tables back; arrays pass through unchanged.
export function toRows(table) {
  if (Array.isArray(table) || !table?.cols) return table;
  const fields = Object.keys(table.cols);
  const n = table.n ?? table.cols[fields[0]]?.length ?? 0;
  const rows = new Array(n);
  for (let i = 0; i < n; i++) {
    const row = {};
    for (const f of fields) row[f] = table.cols[f][i];
    rows[i] = row;
  }
  return rows;
}

export function normalizeSnapBody(body) {
  if (!body || typeof body !== 'object') return body;
  const out = { ...body, data: toRows(body.data) };
  if (body.compareData !== undefined) out.compareData = toRows(body.compareData);
  return out;
}

// Formations an export covers, read from its "Formation" breakdown rows, as
// [{ name: 'SB vs BB', share: 0.69 }, ...] sorted by hands. Used to explain an
// export that has no matchup filter (query.matchups is empty) and so mixes
// several spots the app keeps apart.
export function exportFormations(body) {
  const rows = Array.isArray(body?.data) ? body.data : [];
  const overall = rows.find(r => r.metric === 'Overall')?.hits;
  const formations = rows.filter(r => r.metric === 'Formation' && r.value);
  const total = overall || formations.reduce((s, r) => s + (r.hits || 0), 0);
  return formations
    .map(r => ({ name: String(r.value).trim(), share: total ? (r.hits || 0) / total : 0 }))
    .sort((a, b) => b.share - a.share);
}
