import { useMemo, useState, useRef, useEffect, createContext, useContext } from 'react';
import { createPortal } from 'react-dom';

const EVUnitCtx = createContext('bb');

// pctFrac: an exact pot-relative EV (fraction) when the data carries one —
// snap's bluffVevPct — so the % view matches snap instead of re-deriving it.
function fmtEV(evBB, potSize, evUnit, pctFrac = null) {
  if (evUnit === 'pct') {
    const v = pctFrac != null ? pctFrac * 100 : (potSize > 0 ? evBB / potSize * 100 : 0);
    return { v, dp: 1, suffix: '%' };
  }
  return { v: evBB, dp: 2, suffix: ' BB' };
}
import { MATCHUPS, fmtCount } from '../lib/data';
import { adaptTableData } from '../lib/adaptData';
import { estimateStat, estimateResponse, STATS } from '../lib/estimate';
import { getBoardTextures } from '../lib/boardTextures';
import { inferSizeSequence, inferSizeSeqPattern, prospectiveBetStreet, matchesSizeSeq, patternLabel, sizeToken } from '../lib/sizing';

function detectMode(line, hero, matchup) {
  const m = MATCHUPS.find(x => x.id === matchup);
  const lastActor = line.length > 0 ? line[line.length - 1].actor : null;
  const street = line.length > 0 ? line[line.length - 1].street : "flop";
  const nextActor = lastActor === m.ip ? m.oop : (lastActor === m.oop ? m.ip : m.oop);
  const lastAction = line.length > 0 ? line[line.length - 1].action : null;

  const facing = lastAction === "bet" || lastAction === "raise";
  return { mode: facing ? "facing" : "bet", actor: nextActor, street, facingAction: facing ? lastAction : null };
}

export default function ResultsPane({ line, hero, matchup, filters, board, setBoard, spotData: facingSpotData, raiseSpotData, betFoldData, onUpload }) {
  const ctx = useMemo(() => detectMode(line, hero, matchup), [line, matchup]);
  const street = ctx.street.charAt(0).toUpperCase() + ctx.street.slice(1);

  // Bet mode reads the RESPONDER's fold file (see betResponseFoldLine): its
  // rows hold the bettor's bluff EV and the responder's fold/call/raise, split
  // by the bettor's size on this street ("<Street> Bet Size"). Facing mode
  // keeps the bettor's own file (catchVev on the bet rows).
  const isBet = ctx.mode === 'bet';
  const spotData = isBet ? betFoldData : facingSpotData;
  const betStreet = isBet ? (prospectiveBetStreet(line) ?? ctx.street) : ctx.street;
  const sizeMetric = isBet ? betStreet.charAt(0).toUpperCase() + betStreet.slice(1) + ' Bet Size' : 'Size';

  const [evUnit, setEvUnit] = useState('pct');
  useEffect(() => {
    function onKey(e) {
      if (e.shiftKey && e.key === 'B') setEvUnit(u => u === 'bb' ? 'pct' : 'bb');
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const boardTextures = useMemo(() => getBoardTextures(board), [board]);

  const realSizeData = useMemo(
    () => Array.isArray(spotData) ? adaptTableData(spotData, sizeMetric) : null,
    [spotData, sizeMetric]
  );
  const realRaiseData = useMemo(() => {
    if (!Array.isArray(raiseSpotData)) return null;
    // Data files have separate 'Flop Bet Size' / 'Turn Bet Size' / 'River Bet Size'
    // metrics. Pick the one matching the current street, otherwise the rows are
    // just the placeholder 'Check' value for streets that haven't been bet on.
    const metric = ctx.street.charAt(0).toUpperCase() + ctx.street.slice(1) + ' Bet Size';
    return adaptTableData(raiseSpotData, metric);
  }, [raiseSpotData, ctx.street]);
  const realBluffRaiseData = useMemo(
    () => Array.isArray(raiseSpotData) ? adaptTableData(raiseSpotData, 'Vs. Raise Size') : null,
    [raiseSpotData]
  );
  const realRaiseTextureData = useMemo(() => {
    if (!Array.isArray(raiseSpotData)) return null;
    const all = adaptTableData(raiseSpotData, 'Texture');
    if (!all || !boardTextures.length) return all;
    const matchSet = new Set(boardTextures);
    return { overall: all.overall, rows: all.rows.filter(r => matchSet.has(r.label)) };
  }, [raiseSpotData, boardTextures]);
  const realTextureData = useMemo(() => {
    if (!Array.isArray(spotData)) return null;
    const all = adaptTableData(spotData, 'Texture');
    if (!all || !boardTextures.length) return all;
    const matchSet = new Set(boardTextures);
    return { overall: all.overall, rows: all.rows.filter(r => matchSet.has(r.label)) };
  }, [spotData, boardTextures]);
  const realSizeSeqData = useMemo(
    () => Array.isArray(spotData) ? adaptTableData(spotData, 'Size Sequence') : null,
    [spotData]
  );
  const raiseSizeSeqData = useMemo(
    () => Array.isArray(raiseSpotData) ? adaptTableData(raiseSpotData, 'Size Sequence') : null,
    [raiseSpotData]
  );

  // The sizing path the user picked on the timeline (e.g. "L-L-L"), and the
  // filter pattern — which in "bet" mode appends a wildcard for the bet being
  // chosen, so e.g. choosing a river size after "S-M" filters to "S-M-*".
  const sizeSeq = useMemo(() => inferSizeSequence(line), [line]);
  const sizeSeqPattern = useMemo(
    () => inferSizeSeqPattern(line, ctx.mode === 'bet' ? prospectiveBetStreet(line) : null),
    [line, ctx.mode]
  );
  const sizeSeqDisplay = useMemo(() => patternLabel(sizeSeqPattern), [sizeSeqPattern]);
  // Size of the bet being faced (facing mode): the last bet/raise on the line.
  const currentSize = useMemo(() => {
    const last = line.length ? line[line.length - 1] : null;
    return last && (last.action === 'bet' || last.action === 'raise') ? (last.sizing || 0) : 0;
  }, [line]);

  // Bet mode: the size hero intends to bet, picked in the summary. It drives the
  // size and path layers of the estimate. Cleared whenever the line moves on.
  const [betSize, setBetSize] = useState(0);
  useEffect(() => { setBetSize(0); }, [line.length, ctx.mode]);
  const layerSize = isBet ? betSize : currentSize;
  // Full size-sequence label for the bet in question, e.g. "S-X-L". In bet mode
  // the trailing wildcard is filled with the intended size; any unpicked
  // earlier size leaves no path to match.
  const seqLabel = useMemo(() => {
    if (!sizeSeqPattern) return null;
    const toks = [...sizeSeqPattern];
    if (isBet) {
      const t = sizeToken(betSize);
      if (!t) return null;
      toks[toks.length - 1] = t;
    }
    return toks.every(Boolean) ? toks.join('-') : null;
  }, [sizeSeqPattern, isBet, betSize]);
  const betSizeOptions = useMemo(() => {
    if (!isBet || !Array.isArray(spotData)) return [];
    return spotData
      .filter(r => r.metric === sizeMetric && /^\d+%/.test((r.value ?? '').trim()) && (r.opps ?? 0) >= 20)
      .map(r => ({ size: Math.round(parseFloat(r.value)), n: r.opps }))
      .sort((x, y) => x.size - y.size);
  }, [isBet, spotData, sizeMetric]);

  // Node estimates (lib/estimate): Average is the Overall row with its standard
  // error; the board column layers this board's textures and the size/path in
  // play onto it, each shrunk by its own sample.
  const summary = useMemo(() => {
    if (!Array.isArray(spotData)) return null;
    const raiseMetric = ctx.street.charAt(0).toUpperCase() + ctx.street.slice(1) + ' Bet Size';
    const build = (layers) => {
      const main = { rows: spotData, sizeMetric, ...layers };
      const raiseArgs = { rows: raiseSpotData, sizeMetric: raiseMetric, ...layers, size: layers.size ? currentSize : 0 };
      return {
        response: estimateResponse(main),
        evs: isBet
          ? [{ label: 'Bluff EV', est: estimateStat({ ...main, spec: STATS.bluffEV }), potSize: realSizeData?.overall?.potSize }]
          : [
              { label: 'Call EV', est: estimateStat({ ...main, spec: STATS.callEV }), potSize: realSizeData?.overall?.potSize },
              { label: 'Bluff EV', est: Array.isArray(raiseSpotData) ? estimateStat({ ...raiseArgs, spec: STATS.bluffEV }) : null, potSize: realRaiseData?.overall?.potSize },
            ],
      };
    };
    const average = build({});
    const layers = { textures: boardTextures, size: layerSize, seqLabel };
    const board = build(layers);
    const anyLayer = boardTextures.length > 0 || (layerSize > 0) || !!seqLabel;
    return { average, board: anyLayer ? board : null };
  }, [spotData, raiseSpotData, isBet, sizeMetric, ctx.street, boardTextures, layerSize, seqLabel, currentSize, realSizeData, realRaiseData]);

  if (spotData === null) {
    return (
      <div className="results">
        <div className="empty-state">
          <div className="es-title">No data for this spot</div>
          <div className="es-sub">Upload a JSON file for this matchup and line to see population statistics.</div>
          {onUpload && (
            <button className="ghost-btn es-upload-btn" onClick={onUpload}>Upload JSON</button>
          )}
        </div>
      </div>
    );
  }

  if (spotData === undefined) {
    return (
      <div className="results">
        <div className="empty-state">
          <div className="es-title">Loading…</div>
        </div>
      </div>
    );
  }

  return (
    <EVUnitCtx.Provider value={evUnit}>
    <div className="results">
      <div className="results-head">
        <div className="rh-titleblock">
          <div className="rh-eyebrow">Next decision</div>
          <div className="rh-title">
            <span className="rh-actor">{ctx.actor}</span>
            <span className="rh-sep">/</span>
            <span className="rh-street">{street.toUpperCase()}</span>
            {realSizeData?.overall?.potSize > 0 && (
              <>
                <span className="rh-sep">/</span>
                <span className="rh-pot-inline">~{realSizeData.overall.potSize.toFixed(1)}<span className="rh-pot-unit">bb</span></span>
              </>
            )}
            {sizeSeqPattern && (
              <>
                <span className="rh-sep">/</span>
                <span className="rh-sizeseq" title="Bet-size sequence — first bet per street (S 0-45% · M 45-70% · L 70-105% · OB 105%+). * = a size not yet picked (the bet you're choosing).">{sizeSeqDisplay}</span>
              </>
            )}
          </div>
        </div>
      </div>

      <TableTabs mode={ctx.mode} street={betStreet} facingAction={ctx.facingAction} sizeData={realSizeData} textureData={realTextureData} raiseData={realRaiseData} raiseTextureData={realRaiseTextureData} bluffRaiseData={realBluffRaiseData} sizeSeqData={realSizeSeqData} summary={summary} hasBoard={boardTextures.length > 0} layerSize={layerSize} seqLabel={seqLabel} betSize={betSize} setBetSize={setBetSize} betSizeOptions={betSizeOptions} sizeSeq={sizeSeq} sizeSeqPattern={sizeSeqPattern} currentSize={currentSize} />
    </div>
    </EVUnitCtx.Provider>
  );
}

// ─── Table tabs ──────────────────────────────────────────────────────────────

const PART_LABEL = { texture: (p) => `${p.label} textures`, size: (p) => `Bet ${p.label}`, path: (p) => `Path ${p.label}` };

function fmtSigned(v, dp = 1) { return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(dp); }

// How the board column's EV was built: Average, then each layer's shrunk move.
function EstimateTip({ est }) {
  return (
    <div className="tt-content">
      <div className="tt-kv"><span>Average</span><span>{fmtSigned(est.base * 100)}% ±{(1.96 * est.baseSe * 100).toFixed(1)}</span></div>
      {est.parts.map((p, i) => (
        <div className="tt-kv" key={i}>
          <span>{PART_LABEL[p.kind](p)}</span>
          <span>{fmtSigned(p.dev * 100)}</span>
        </div>
      ))}
      <div className="tt-sep" />
      <div className="tt-kv"><span>Estimate</span><span>{fmtSigned(est.value * 100)}% ±{(1.96 * est.se * 100).toFixed(1)}</span></div>
      <div className="tt-note">Each layer moves the estimate by its difference from the level above, shrunk by its own sample: big, consistent rows count almost fully, small noisy ones barely, and a clear outlier keeps most of its difference. The narrowest matching texture leads. ± is a 95% interval.</div>
    </div>
  );
}

// Profitable / Losing only when the 95% interval clears zero.
function verdict(est) {
  if (!est || est.se == null) return null;
  if (est.lo > 0) return { cls: 'pos', text: 'Profitable' };
  if (est.hi < 0) return { cls: 'neg', text: 'Losing' };
  return { cls: 'unclear', text: 'Unclear' };
}

function EVStat({ label, est, potSize, tip }) {
  const evUnit = useContext(EVUnitCtx);
  if (!est) return null;
  const inBB = evUnit !== 'pct' && potSize > 0;
  const scale = inBB ? potSize : 100;
  const dp = inBB ? 2 : 1;
  const suffix = inBB ? ' BB' : '%';
  const v = verdict(est);
  const body = (
    <div className="ss-stat ss-stat-ev">
      <span className="ss-stat-label">{label}{v && <> <span className={'ss-verdict ' + v.cls}>{v.text}</span></>}</span>
      <span className={'ss-stat-val ' + (est.value >= 0 ? 'pos' : 'neg')}>
        {fmtSigned(est.value * scale, dp)}{suffix}
        {est.se != null && <span className="ss-ci">±{(1.96 * est.se * scale).toFixed(dp)}</span>}
      </span>
    </div>
  );
  return tip && est.se != null ? <Tooltip tip={<EstimateTip est={est} />}>{body}</Tooltip> : body;
}

function SpotSummary({ mode, facingAction, summary, hasBoard, layerSize, seqLabel, betSize, setBetSize, betSizeOptions }) {
  if (!summary?.average?.response) return null;
  const actionLabel = mode === "bet" ? "bet" : (facingAction ?? "bet");
  const sizing = seqLabel ?? (layerSize ? `${layerSize}%` : null);
  const boardLabel = hasBoard
    ? `This board${sizing ? ' · ' + sizing : ''} vs ${actionLabel}`
    : `${sizing} vs ${actionLabel}`;
  const cols = [
    { key: 'avg', label: "Average vs " + actionLabel, data: summary.average, tip: false },
    ...(summary.board?.response ? [{ key: 'board', label: boardLabel, data: summary.board, tip: true }] : []),
  ];

  return (
    <div className="spot-summary-wrap">
      {mode === "bet" && betSizeOptions.length > 0 && (
        <label className="ss-betsize" htmlFor="ss-betsize-select">
          <span>Your bet size</span>
          <select id="ss-betsize-select" value={betSize} onChange={(e) => setBetSize(Number(e.target.value))}>
            <option value={0}>Any size</option>
            {betSizeOptions.map(o => <option key={o.size} value={o.size}>{o.size}% · {fmtCount(o.n)}</option>)}
          </select>
        </label>
      )}
      <div className="spot-summary">
        {cols.map(({ key, label, data, tip }) => {
          const r = data.response;
          return (
            <div key={key} className="ss-col">
              <div className="ss-col-label">{label}</div>
              <div className="ss-stats">
                <div className="ss-stat">
                  <span className="ss-stat-label">Fold</span>
                  <span className="ss-stat-val">{(r.fold.value * 100).toFixed(0)}%</span>
                </div>
                <div className="ss-stat">
                  <span className="ss-stat-label">Call</span>
                  <span className="ss-stat-val">{(r.call.value * 100).toFixed(0)}%</span>
                </div>
                {r.raise && r.raise.value > 0.01 && (
                  <div className="ss-stat">
                    <span className="ss-stat-label">Raise</span>
                    <span className="ss-stat-val">{(r.raise.value * 100).toFixed(0)}%</span>
                  </div>
                )}
                {data.evs.map(ev => <EVStat key={ev.label} label={ev.label} est={ev.est} potSize={ev.potSize} tip={tip} />)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TableTabs({ mode, street, facingAction, sizeData, textureData, raiseData, raiseTextureData, bluffRaiseData, sizeSeqData, summary, hasBoard, layerSize, seqLabel, betSize, setBetSize, betSizeOptions, sizeSeq, sizeSeqPattern, currentSize }) {
  const [tab, setTab] = useState("size");
  const isFacing = mode === "facing";
  // The bluff-raise tabs are always relevant when facing a bet (you can raise),
  // but the underlying data isn't always exported for the spot. Show them as
  // disabled rather than hiding them, so it's clear data is missing vs absent.
  const hasVsSize = !!raiseData;       // also gates the raise-texture tab
  const hasBySize = !!bluffRaiseData;
  const hasSeq = !!(sizeSeqData && sizeSeqData.rows.length);

  const ttab = (id, label, disabled = false) => (
    <button
      className={"ttab" + (tab === id ? " active" : "") + (disabled ? " disabled" : "")}
      onClick={disabled ? undefined : () => setTab(id)}
      disabled={disabled}
      title={disabled ? "No data for this spot" : undefined}
    >{label}</button>
  );

  return (
    <div className="table-tabs">
      <SpotSummary mode={mode} facingAction={facingAction} summary={summary} hasBoard={hasBoard} layerSize={layerSize} seqLabel={seqLabel} betSize={betSize} setBetSize={setBetSize} betSizeOptions={betSizeOptions} />
      <div className="ttabs-bar">
        {ttab("size", isFacing ? "Call EV by size" : "By size")}
        {ttab("texture", isFacing ? "Call EV by texture" : "By texture")}
        {isFacing && ttab("raise-size", "Bluff EV vs size", !hasVsSize)}
        {isFacing && ttab("bluff-raise-size", "Bluff EV by size", !hasBySize)}
        {isFacing && ttab("raise-texture", "Bluff EV by texture", !hasVsSize)}
        {ttab("size-seq", "Size sequence", !hasSeq)}
      </div>
      {tab === "size" && (
        mode === "bet"
          ? <BetSizeTable street={street} data={sizeData} />
          : <FacingSizeTable street={street} data={sizeData} highlightSize={currentSize} />
      )}
      {tab === "texture" && (
        mode === "bet"
          ? <BetTextureTable street={street} data={textureData} />
          : <FacingTextureTable street={street} data={textureData} />
      )}
      {tab === "raise-size" && hasVsSize && (
        <RaiseSizeTable street={street} data={raiseData} label="Bet Size" highlightSize={currentSize} />
      )}
      {tab === "raise-texture" && hasVsSize && (
        <RaiseSizeTable street={street} data={raiseTextureData} label="Texture" />
      )}
      {tab === "bluff-raise-size" && hasBySize && (
        <RaiseSizeTable street={street} data={bluffRaiseData} label="Raise Size" />
      )}
      {tab === "size-seq" && hasSeq && (
        <SizeSeqTable data={sizeSeqData} highlight={sizeSeq} pattern={sizeSeqPattern} />
      )}
    </div>
  );
}

// ─── Shared bits ────────────────────────────────────────────────────────────

function Tooltip({ children, tip }) {
  const [rect, setRect] = useState(null);
  const ref = useRef(null);
  if (!tip) return children;
  return (
    <span
      ref={ref}
      className="tt-wrap"
      onMouseEnter={() => setRect(ref.current?.getBoundingClientRect())}
      onMouseLeave={() => setRect(null)}
    >
      {children}
      {rect && createPortal(
        <div className="tt-box" style={{
          bottom: window.innerHeight - rect.top + 8,
          right: window.innerWidth - rect.right,
        }}>
          {tip}
        </div>,
        document.body
      )}
    </span>
  );
}

function BluffEVTip({ row }) {
  const evUnit = useContext(EVUnitCtx);
  if (!row.next || !(row.sizeRatio > 0)) return null;
  const mdf = 1 / (1 + row.sizeRatio) * 100;
  const foldPct = row.next.bf * 100;
  const callPct = row.next.bc * 100;
  // Fold rows carry snap's measured EV; otherwise fall back to the fold/call estimate.
  const measured = row.bluffEVPct != null;
  const evBB = measured ? row.bluffEV : (row.next.bf - row.next.bc * row.sizeRatio) * row.potSize;
  const { v, dp, suffix } = fmtEV(evBB, row.potSize, evUnit, measured ? row.bluffEVPct : null);
  const overFolds = foldPct > (100 - mdf);
  return (
    <div className="tt-content">
      <div className="tt-kv"><span>MDF</span><span>{mdf.toFixed(1)}%</span></div>
      <div className="tt-kv">
        <span>Villain folds</span>
        <span className={overFolds ? 'pos' : 'neg'}>{foldPct.toFixed(1)}%</span>
      </div>
      <div className="tt-sep" />
      {measured
        ? <div className="tt-note">Measured from the hands villain faced this bet (same figure as snap).</div>
        : <div className="tt-formula">{foldPct.toFixed(1)} − {callPct.toFixed(1)} × {row.sizeRatio.toFixed(2)}</div>}
      <div className={"tt-result " + (v >= 0 ? 'pos' : 'neg')}>{v >= 0 ? '+' : ''}{Math.abs(v).toFixed(dp)}{suffix} EV per bluff</div>
    </div>
  );
}

function CallEVTip({ row }) {
  const evUnit = useContext(EVUnitCtx);
  if (!(row.sizeRatio > 0)) return null;
  const reqEq = row.sizeRatio / (1 + row.sizeRatio) * 100;
  const { v, dp, suffix } = fmtEV(row.callEV, row.potSize, evUnit);
  return (
    <div className="tt-content">
      <div className="tt-kv"><span>Bet size</span><span>{(row.sizeRatio * 100).toFixed(0)}% pot</span></div>
      <div className="tt-kv"><span>Required equity</span><span>{reqEq.toFixed(1)}%</span></div>
      <div className="tt-sep" />
      <div className={"tt-result " + (v >= 0 ? 'pos' : 'neg')}>
        {v >= 0 ? '+' : ''}{Math.abs(v).toFixed(dp)}{suffix} EV when calling
      </div>
    </div>
  );
}

function Trend({ delta }) {
  const abs = Math.abs(delta);
  let cls, glyph;
  if (abs < 0.04) { cls = "flat"; glyph = "→"; }
  else if (delta > 0) { cls = "up"; glyph = "↗"; }
  else { cls = "down"; glyph = "↘"; }
  return <span className={"trend " + cls}>{glyph}</span>;
}

function SampleCell({ row }) {
  const a = fmtCount(row.sample);
  const b = fmtCount(row.ofN);
  const isLow = row.sample < 200;
  return (
    <span className={"sample-text" + (isLow ? " low" : "")}>{a}<span className="sep">/</span>{b}</span>
  );
}

function EVCell({ evBB, potSize, pct = null }) {
  const evUnit = useContext(EVUnitCtx);
  const { v, dp, suffix } = fmtEV(evBB, potSize, evUnit, pct);
  const isPos = v >= 0;
  return (
    <span className={"ev-cell " + (isPos ? "pos" : "neg")}>
      <Trend delta={isPos ? 1 : -1} />
      <span className="ev-num">{isPos ? "+" : "−"}{Math.abs(v).toFixed(dp)}{suffix}</span>
    </span>
  );
}

// ─── Sort helpers ────────────────────────────────────────────────────────────

function useSortState() {
  const [sort, setSort] = useState({ col: null, dir: 'desc' });
  const cycle = (col) => setSort(prev => {
    if (prev.col !== col) return { col, dir: 'desc' };
    if (prev.dir === 'desc') return { col, dir: 'asc' };
    return { col: null, dir: 'desc' };
  });
  return [sort, cycle];
}

function sortRows(rows, sort, accessors) {
  if (!sort.col || !accessors[sort.col]) return rows;
  const get = accessors[sort.col];
  return [...rows].sort((a, b) => {
    const va = get(a), vb = get(b);
    let cmp;
    if (typeof va === 'string') {
      const na = parseFloat(va), nb = parseFloat(vb);
      cmp = (!isNaN(na) && !isNaN(nb)) ? nb - na : vb.localeCompare(va);
    } else {
      cmp = vb - va;
    }
    return sort.dir === 'asc' ? -cmp : cmp;
  });
}

function SortTh({ col, sort, onSort, className, children }) {
  const active = sort.col === col;
  return (
    <th
      className={'sortable' + (active ? ' sorted' : '') + (className ? ' ' + className : '')}
      onClick={() => onSort(col)}
    >
      {children}
      <span className="sort-icon">{active ? (sort.dir === 'desc' ? '↓' : '↑') : ''}</span>
    </th>
  );
}

// ─── Tables ─────────────────────────────────────────────────────────────────

const BET_ACCESSORS = {
  label: r => r.label,
  sample: r => r.sample,
  bluffEV: r => r.bluffEV,
};

function BetSizeTable({ street, data }) {
  const [sort, cycleSort] = useSortState();
  if (!data) return null;
  const rows = sortRows(data.rows, sort, BET_ACCESSORS);
  const headerLabel = (street === "river" ? "River" : street === "turn" ? "Turn" : "Flop") + " Bet Size";

  return (
    <div className="data-table-wrap">
      <table className="data-table cols-betsize">
        <colgroup>
          <col className="col-label" />
          <col className="col-sample" />
          <col className="col-ev" />
        </colgroup>
        <thead>
          <tr>
            <SortTh col="label" sort={sort} onSort={cycleSort} className="ta-l">{headerLabel}</SortTh>
            <SortTh col="sample" sort={sort} onSort={cycleSort} className="ta-l">Sample</SortTh>
            <SortTh col="bluffEV" sort={sort} onSort={cycleSort} className="ta-r">Bluff EV</SortTh>
          </tr>
        </thead>
        <tbody>
          <BetSizeRow row={data.overall} isOverall />
          {rows.map((row, i) => <BetSizeRow key={i} row={row} />)}
        </tbody>
      </table>
    </div>
  );
}

// True when a size-table row label (e.g. "75% ") matches the faced bet size.
function sizeMatches(label, size) {
  return !!size && Math.round(parseFloat(label)) === size;
}

function BetSizeRow({ row, isOverall, highlight, rowRef }) {
  return (
    <tr className={(isOverall ? "overall-row" : "") + (highlight ? " row-hl" : "")} ref={rowRef || null}>
      <td className="ta-l size-label">{row.label}{highlight && <span className="row-tag">facing</span>}</td>
      <td className="ta-l"><SampleCell row={row} /></td>
      <td className="ta-r">
        <Tooltip tip={<BluffEVTip row={row} />}>
          <EVCell evBB={row.bluffEV} potSize={row.potSize} pct={row.bluffEVPct} />
        </Tooltip>
      </td>
    </tr>
  );
}

function RaiseSizeTable({ data, label, highlightSize }) {
  const [sort, cycleSort] = useSortState();
  const hlRef = useRef(null);
  useEffect(() => { hlRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [highlightSize, sort.col, sort.dir]);
  if (!data) return null;
  const rows = sortRows(data.rows, sort, BET_ACCESSORS);

  return (
    <div className="data-table-wrap">
      <table className="data-table cols-betsize">
        <colgroup>
          <col className="col-label" />
          <col className="col-sample" />
          <col className="col-ev" />
        </colgroup>
        <thead>
          <tr>
            <SortTh col="label" sort={sort} onSort={cycleSort} className="ta-l">{label}</SortTh>
            <SortTh col="sample" sort={sort} onSort={cycleSort} className="ta-l">Sample</SortTh>
            <SortTh col="bluffEV" sort={sort} onSort={cycleSort} className="ta-r">Bluff EV</SortTh>
          </tr>
        </thead>
        <tbody>
          <BetSizeRow row={data.overall} isOverall />
          {rows.map((row, i) => {
            const hl = sizeMatches(row.label, highlightSize);
            return <BetSizeRow key={i} row={row} highlight={hl} rowRef={hl ? hlRef : null} />;
          })}
        </tbody>
      </table>
    </div>
  );
}

function BetTextureTable({ street, data, boardTextures }) {
  const [sort, cycleSort] = useSortState();
  if (!data) return null;
  const rows = sortRows(data.rows, sort, BET_ACCESSORS);

  return (
    <div className="data-table-wrap">
      <table className="data-table cols-betsize">
        <colgroup>
          <col className="col-label" />
          <col className="col-sample" />
          <col className="col-ev" />
        </colgroup>
        <thead>
          <tr>
            <SortTh col="label" sort={sort} onSort={cycleSort} className="ta-l">Texture</SortTh>
            <SortTh col="sample" sort={sort} onSort={cycleSort} className="ta-l">Sample</SortTh>
            <SortTh col="bluffEV" sort={sort} onSort={cycleSort} className="ta-r">Bluff EV</SortTh>
          </tr>
        </thead>
        <tbody>
          <BetSizeRow row={data.overall} isOverall />
          {rows.map((row, i) => <BetSizeRow key={i} row={row} />)}
        </tbody>
      </table>
    </div>
  );
}

const FACING_ACCESSORS = {
  label: r => r.label,
  sample: r => r.sample,
  callEV: r => r.callEV,
};

function FacingSizeTable({ street, data, highlightSize }) {
  const [sort, cycleSort] = useSortState();
  const hlRef = useRef(null);
  useEffect(() => { hlRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [highlightSize, sort.col, sort.dir]);
  if (!data) return null;
  const rows = sortRows(data.rows, sort, FACING_ACCESSORS);

  return (
    <div className="data-table-wrap">
      <table className="data-table cols-facing">
        <colgroup>
          <col className="col-label" />
          <col className="col-sample" />
          <col className="col-ev" />
        </colgroup>
        <thead>
          <tr>
            <SortTh col="label" sort={sort} onSort={cycleSort} className="ta-l">Size</SortTh>
            <SortTh col="sample" sort={sort} onSort={cycleSort} className="ta-l">Sample</SortTh>
            <SortTh col="callEV" sort={sort} onSort={cycleSort} className="ta-r">Call EV</SortTh>
          </tr>
        </thead>
        <tbody>
          <FacingRow row={data.overall} isOverall />
          {rows.map((row, i) => {
            const hl = sizeMatches(row.label, highlightSize);
            return <FacingRow key={i} row={row} highlight={hl} rowRef={hl ? hlRef : null} />;
          })}
        </tbody>
      </table>
    </div>
  );
}

function FacingTextureTable({ street, data }) {
  const [sort, cycleSort] = useSortState();
  if (!data) return null;
  const rows = sortRows(data.rows, sort, FACING_ACCESSORS);

  return (
    <div className="data-table-wrap">
      <table className="data-table cols-texture">
        <colgroup>
          <col className="col-label" />
          <col className="col-sample" />
          <col className="col-ev" />
        </colgroup>
        <thead>
          <tr>
            <SortTh col="label" sort={sort} onSort={cycleSort} className="ta-l">Texture</SortTh>
            <SortTh col="sample" sort={sort} onSort={cycleSort} className="ta-l">Sample</SortTh>
            <SortTh col="callEV" sort={sort} onSort={cycleSort} className="ta-r">Call EV</SortTh>
          </tr>
        </thead>
        <tbody>
          <FacingRow row={data.overall} isOverall isTexture />
          {rows.map((row, i) => <FacingRow key={i} row={row} isTexture />)}
        </tbody>
      </table>
    </div>
  );
}

function FacingRow({ row, isOverall, isTexture, highlight, rowRef }) {
  return (
    <tr className={(isOverall ? "overall-row" : "") + (highlight ? " row-hl" : "")} ref={rowRef || null}>
      <td className="ta-l size-label">{row.label}{highlight && <span className="row-tag">facing</span>}</td>
      <td className="ta-l"><SampleCell row={row} /></td>
      <td className="ta-r">
        <Tooltip tip={<CallEVTip row={row} />}>
          <EVCell evBB={row.callEV} potSize={row.potSize} />
        </Tooltip>
      </td>
    </tr>
  );
}

const SEQ_ACCESSORS = {
  label: r => r.label,
  sample: r => r.sample,
  fold: r => r.next.bf,
  bluffEV: r => r.bluffEV,
  callEV: r => r.callEV,
};

// Minimum sample a sequence needs before it can win a "best bluff/value" badge,
// so noisy low-sample rows can't claim them.
const BEST_MIN_SAMPLE = 50;

// One bet-size token per street where a bet went in (flop→turn→river), e.g.
// "S-L-OB". Fold/Bluff EV/Call EV describe villain's response to the *final*
// bet of the sequence, so the table answers "which sizing path folds villain
// out most / bluffs best". Defaults to most-sampled first so the leading rows'
// bluff EV is trustworthy — single-hand sequences carry wild EVs that would
// otherwise dominate a Bluff-EV sort. Click Bluff EV to rank by it directly.
function SizeSeqTable({ data, highlight, pattern }) {
  const [sort, cycleSort] = useSortState();
  // Filter to sequences that fit the picked sizes (unpicked streets = wildcards).
  // Defaults on whenever there's a pattern so it's pre-applied for every line;
  // uncheck to see all sequences.
  const [matchOnly, setMatchOnly] = useState(true);
  const canFilter = !!pattern;
  const active = canFilter && matchOnly;

  const base = [...data.rows].sort((a, b) => b.sample - a.sample);
  const filtered = active ? base.filter(r => matchesSizeSeq(r.label, pattern)) : base;
  const rows = sortRows(filtered, sort, SEQ_ACCESSORS);

  // Best-size badges, picked over the rows on screen (so they respond to the
  // filter). Only rows with enough sample are eligible, and only when there are
  // ≥2 to compare — a lone row being "best" is meaningless. Best bluff = highest
  // bluff EV; best value = most extracted when called (call% × size).
  const valueScore = r => r.next.bc * r.sizeRatio;
  const eligible = rows.filter(r => r.sample >= BEST_MIN_SAMPLE);
  const bestBluff = eligible.length >= 2 ? eligible.reduce((b, r) => r.bluffEV > b.bluffEV ? r : b) : null;
  const bestValue = eligible.length >= 2 ? eligible.reduce((b, r) => valueScore(r) > valueScore(b) ? r : b) : null;

  // Scroll the picked sequence into view when it (or the sort/filter) changes.
  const hlRef = useRef(null);
  useEffect(() => {
    hlRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [highlight, sort.col, sort.dir, active]);

  return (
    <div className="data-table-wrap">
      <div className="seq-legend">
        <span className="seq-legend-label">Per street</span>
        <span><b>S</b> small</span>
        <span><b>M</b> med</span>
        <span><b>L</b> large</span>
        <span><b>OB</b> overbet</span>
        {canFilter && (
          <label className="seq-filter">
            <input type="checkbox" checked={matchOnly} onChange={e => setMatchOnly(e.target.checked)} />
            Match {patternLabel(pattern)} ({rows.length}/{base.length})
          </label>
        )}
      </div>
      <table className="data-table cols-seq">
        <colgroup>
          <col className="col-label" />
          <col className="col-sample" />
          <col className="col-fold" />
          <col className="col-ev" />
          <col className="col-ev" />
        </colgroup>
        <thead>
          <tr>
            <SortTh col="label" sort={sort} onSort={cycleSort} className="ta-l">Sequence</SortTh>
            <SortTh col="sample" sort={sort} onSort={cycleSort} className="ta-l">Sample</SortTh>
            <SortTh col="fold" sort={sort} onSort={cycleSort} className="ta-r">Fold</SortTh>
            <SortTh col="bluffEV" sort={sort} onSort={cycleSort} className="ta-r">Bluff EV</SortTh>
            <SortTh col="callEV" sort={sort} onSort={cycleSort} className="ta-r">Call EV</SortTh>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr><td className="ta-l seq-empty" colSpan={5}>No sampled sequences match {patternLabel(pattern)}</td></tr>
          )}
          {rows.map((row, i) => {
            const isHl = row.label === highlight;
            return (
            <tr key={i} className={isHl ? "row-hl" : ""} ref={isHl ? hlRef : null}>
              <td className="ta-l size-label seq-label">
                {row.label}
                {isHl && <span className="row-tag">picked</span>}
                {row === bestBluff && (
                  <Tooltip tip={<div className="tt-content"><div className="tt-note">Highest bluff EV of the shown sizes (fold% − call%×size).</div></div>}>
                    <span className="badge-bluff">best bluff</span>
                  </Tooltip>
                )}
                {row === bestValue && (
                  <Tooltip tip={<div className="tt-content"><div className="tt-note">Extracts the most when called (call% × size) — assumes a value hand.</div></div>}>
                    <span className="badge-value">best value</span>
                  </Tooltip>
                )}
              </td>
              <td className="ta-l"><SampleCell row={row} /></td>
              <td className="ta-r seq-fold">{(row.next.bf * 100).toFixed(0)}%</td>
              <td className="ta-r">
                <Tooltip tip={<BluffEVTip row={row} />}>
                  <EVCell evBB={row.bluffEV} potSize={row.potSize} pct={row.bluffEVPct} />
                </Tooltip>
              </td>
              <td className="ta-r">
                <Tooltip tip={<CallEVTip row={row} />}>
                  <EVCell evBB={row.callEV} potSize={row.potSize} />
                </Tooltip>
              </td>
            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
