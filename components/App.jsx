import { useState, useEffect, useMemo, useRef } from 'react';
import ConfigBar, { BoardCard, POT_TYPES } from './ConfigBar';
import ActionTimeline from './ActionTimeline';
import ResultsPane from './ResultsPane';
import UploadModal from './UploadModal';
import CoverageModal from './CoverageModal';
import SettingsModal from './SettingsModal';
import { useTweaks, TweaksPanel, TweakSection, TweakRadio, TweakToggle } from './TweaksPanel';
import { useSettings } from '../lib/useSettings';
import { MATCHUPS, FILTERS } from '../lib/data';
import { deriveQueryLine, matchupToKey, betResponseFoldLine } from '../lib/spotMatch';
import { findSpot, spotsForMode, spotDataKey, isOopPfr } from '../lib/spots';
import { riverSpotsForPlayer } from '../lib/riverSpots';
import { SHOW_FISH } from '../lib/flags';

const DEFAULT_BOARD = [null, null, null, null, null];

function parseBoard(str) {
  if (!str) return DEFAULT_BOARD;
  const cards = [];
  for (let i = 0; i + 1 < str.length; i += 2) {
    cards.push({ rank: str[i], suit: str[i + 1] });
  }
  while (cards.length < 5) cards.push(null);
  return cards;
}

function serializeBoard(board) {
  return board.filter(Boolean).map(c => c.rank + c.suit).join('');
}

const TWEAK_DEFAULTS = {
  density: "compact",
  showOpponentCard: true,
};

function deriveAutoFilters(board) {
  const matched = [];
  FILTERS.texture.forEach(f => {
    if (f.auto && f.auto(board)) matched.push(f);
  });
  return matched;
}

// Read deep-link state from the URL once, for the initial render. App is a
// client-only component (ssr:false), so window is available here. Doing this in
// the state initializers — rather than a mount effect — avoids racing the
// URL-writing effect, which would otherwise clobber the params back to defaults
// (especially under React StrictMode's double-invoked effects).
function readInitialState() {
  const d = { ipPos: "LP", oopPos: "BB", potType: "srp", playerType: "reg", hero: "LP", chips: [], sizes: {}, board: DEFAULT_BOARD };
  if (typeof window === 'undefined') return d;
  const p = new URLSearchParams(window.location.search);
  if (p.get('ip')) d.ipPos = p.get('ip');
  if (p.get('oop')) d.oopPos = p.get('oop');
  if (p.get('pot')) d.potType = p.get('pot');
  if (p.get('player')) d.playerType = SHOW_FISH ? p.get('player') : 'reg';
  if (p.get('hero')) d.hero = p.get('hero');
  if (p.get('line')) d.chips = p.get('line').split('');
  if (p.get('sizes')) {
    for (const part of p.get('sizes').split('-')) {
      const [i, v] = part.split('x');
      if (i !== '' && v) d.sizes[i] = Number(v);
    }
  }
  if (p.get('board')) d.board = parseBoard(p.get('board'));
  return d;
}

export default function App() {
  const initial = useRef();
  if (!initial.current) initial.current = readInitialState();

  const [ipPos, setIpPos] = useState(initial.current.ipPos);
  const [oopPos, setOopPos] = useState(initial.current.oopPos);
  const [potType, setPotType] = useState(initial.current.potType);
  const [playerType, setPlayerType] = useState(initial.current.playerType);
  const [hero, setHero] = useState(initial.current.hero);
  const [chips, setChips] = useState(initial.current.chips);
  const [sizes, setSizes] = useState(initial.current.sizes);

  const matchup = `${ipPos.toLowerCase()}_${oopPos.toLowerCase()}_${potType}`;
  if (!MATCHUPS.find(x => x.id === matchup)) {
    MATCHUPS.push({
      id: matchup,
      label: `${ipPos} vs ${oopPos}`,
      ip: ipPos, oop: oopPos,
      desc: POT_TYPES.find(p => p.id === potType).full,
    });
  } else {
    const rec = MATCHUPS.find(x => x.id === matchup);
    rec.ip = ipPos; rec.oop = oopPos;
  }

  const [line, setLine] = useState([]);
  const [board, setBoard] = useState(initial.current.board);

  const autoFilters = useMemo(() => deriveAutoFilters(board), [board]);
  const filters = useMemo(() => ({ texture: autoFilters.map(f => f.id), pool: [] }), [autoFilters]);

  const timelineRef = useRef(null);

  const [tweaks, setTweak] = useTweaks(TWEAK_DEFAULTS);

  const [settings, setSetting] = useSettings();
  const mode = settings.advancedMode ? 'advanced' : 'simple';
  const [uploadOpen, setUploadOpen] = useState(false);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [spotData, setSpotData] = useState(undefined);
  const [raiseSpotData, setRaiseSpotData] = useState(undefined);
  const [betFoldData, setBetFoldData] = useState(undefined);
  const [fetchSeq, setFetchSeq] = useState(0);

  const nonMarkerLine = line.filter(a => !a.marker);
  const perspective = hero === ipPos ? 'ip' : 'oop';
  const queryLine = deriveQueryLine(nonMarkerLine, hero);
  // Data keys come from the selected spot (exact positions in advanced mode,
  // grouped in simple); fall back to the grouped key for a not-yet-valid combo.
  const spot = findSpot(mode, ipPos, oopPos, potType);
  const keyFor = (persp) => spot
    ? spotDataKey(spot, playerType, persp)
    : matchupToKey(oopPos, ipPos, potType, playerType, persp);
  const matchupKey = keyFor(perspective);
  const riverSpots = useMemo(() => ({
    ip: riverSpotsForPlayer(keyFor('ip'), false),
    oop: riverSpotsForPlayer(keyFor('oop'), true),
  }), [keyFor('ip'), keyFor('oop')]);
  const lastNonMarkerAction = nonMarkerLine.length > 0 ? nonMarkerLine[nonMarkerLine.length - 1].action : null;
  const lastNonMarkerActor = nonMarkerLine.length > 0 ? nonMarkerLine[nonMarkerLine.length - 1].actor : null;
  const isFacing = lastNonMarkerAction === "bet" || lastNonMarkerAction === "raise";

  // When facing, probe-size data (catchVevPct) lives in the villain's perspective file on
  // the bet rows — not in hero's file. Derive villain's matchup key and query line.
  const villainPos = hero === ipPos ? oopPos : ipPos;
  const villainQueryLine = deriveQueryLine(nonMarkerLine, villainPos);
  const villainMatchupKey = keyFor(hero === ipPos ? 'oop' : 'ip');

  // True when villain made the last bet/raise (hero is the one facing).
  // False when hero raised — in that case villain faces us, so data lives in hero's IP file.
  const villainIsAggressor = isFacing && lastNonMarkerActor === villainPos;
  const heroIsAggressor    = isFacing && lastNonMarkerActor === hero;

  // Speculative routing when there's no bet outstanding — fetch the *would-be
  // bet* file so bluff-EV data is visible without committing to an action.
  // Three ways to land on a bet/check frontier:
  //   1. The root of the flop, before any action — OOP is first to act.
  //   2. The opponent just checked, next-to-act is on bet/check decision.
  //   3. A call ended the street, next-to-act is OOP on the new street.
  // The "next-to-act" is hero or villain depending on perspective.
  const atRoot = nonMarkerLine.length === 0;
  const heroIsOop = hero === oopPos;
  const heroOnCheckBetFrontier =
    (atRoot && heroIsOop) ||
    (lastNonMarkerAction === 'check' && lastNonMarkerActor !== hero) ||
    (lastNonMarkerAction === 'call'  && heroIsOop);
  const villainOnCheckBetFrontier =
    (atRoot && !heroIsOop) ||
    (lastNonMarkerAction === 'check' && lastNonMarkerActor === hero) ||
    (lastNonMarkerAction === 'call'  && !heroIsOop);

  const speculativeLine = heroOnCheckBetFrontier
    ? (queryLine ? queryLine + '-B' : 'B')
    : queryLine;
  const villainSpeculativeLine = villainOnCheckBetFrontier
    ? (villainQueryLine ? villainQueryLine + '-B' : 'B')
    : villainQueryLine;

  // Single source of truth for the line we'll fetch. Empty → nothing to render.
  const effectiveFetchLine = villainIsAggressor
    ? villainQueryLine
    : (villainOnCheckBetFrontier ? villainSpeculativeLine : speculativeLine);

  // Bet mode (no bet outstanding): the bettor's bluff EV and the responder's
  // fold/call/raise live on the RESPONDER's fold row, in the responder's file.
  const bettorIsHero = heroOnCheckBetFrontier;
  const betFoldKey = isFacing ? null : (bettorIsHero ? villainMatchupKey : matchupKey);
  const betFoldLine = isFacing ? null : betResponseFoldLine(nonMarkerLine, bettorIsHero ? villainPos : hero, ipPos);

  useEffect(() => {
    if (!betFoldKey || !betFoldLine) { setBetFoldData(undefined); return; }
    let cancelled = false;
    setBetFoldData(undefined);
    fetch(`/api/data?matchup=${encodeURIComponent(betFoldKey)}&line=${encodeURIComponent(betFoldLine)}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (!cancelled) setBetFoldData(Array.isArray(d?.data) ? d.data : null); })
      .catch(() => { if (!cancelled) setBetFoldData(null); });
    return () => { cancelled = true; };
  }, [betFoldKey, betFoldLine, fetchSeq]);

  useEffect(() => {
    // Snap to the mode's first spot when the current combo isn't one of its tabs
    // (e.g. after switching mode, or a hand-edited URL).
    if (!findSpot(mode, ipPos, oopPos, potType)) {
      const first = spotsForMode(mode)[0];
      setIpPos(first.ip); setOopPos(first.oop); setPotType(first.pot);
    }
  }, [mode, ipPos, oopPos, potType]);

  useEffect(() => {
    // OOP is PFR when: BvB SRP (SB opened) or a blind 3-bets a later opener.
    if (isOopPfr(ipPos, oopPos, potType)) {
      setHero(oopPos);
    } else if (hero !== ipPos && hero !== oopPos) {
      setHero(ipPos);
    }
  }, [ipPos, oopPos, potType]);

  // Optionally clear the board when the spot changes or the line returns to the
  // root node. Gated on the user setting; prev-refs skip the initial mount so a
  // board deep-linked via the URL survives the first render.
  const prevSpot = useRef(`${ipPos}|${oopPos}|${potType}|${playerType}`);
  useEffect(() => {
    const key = `${ipPos}|${oopPos}|${potType}|${playerType}`;
    if (key !== prevSpot.current) {
      // The old action line doesn't apply to a different spot — reset the timeline.
      setChips([]);
      if (settings.clearBoardOnReset) setBoard(DEFAULT_BOARD);
    }
    prevSpot.current = key;
  }, [ipPos, oopPos, potType, playerType, settings.clearBoardOnReset]);

  const prevAtRoot = useRef(nonMarkerLine.length === 0);
  useEffect(() => {
    const atRootNow = nonMarkerLine.length === 0;
    if (settings.clearBoardOnReset && atRootNow && !prevAtRoot.current) setBoard(DEFAULT_BOARD);
    prevAtRoot.current = atRootNow;
  }, [nonMarkerLine.length, settings.clearBoardOnReset]);

  useEffect(() => {
    if (!effectiveFetchLine) {
      setSpotData(undefined);
      setRaiseSpotData(undefined);
      return;
    }
    let cancelled = false;
    setSpotData(undefined);
    setRaiseSpotData(undefined);

    // When villain bet/raised (hero is facing): use villain's file.
    // When hero raised (villain is facing): use hero's file — raise data lives in hero's IP file.
    // When the line just had a check, we're speculating about the next bet —
    // route to whichever side is on the bet/check frontier.
    const fetchKey = (villainIsAggressor || villainOnCheckBetFrontier) ? villainMatchupKey : matchupKey;
    const fetchLine = effectiveFetchLine;
    // Try the speculative line first, then deeper extensions. Don't fall back to
    // the *upstream* (non-speculative) line — its nextActions are semantically
    // different (next-street actions, not response-to-bet), and normalizeNext's
    // suffix-based key matching would surface misleading "fold" rates.
    const candidates = [fetchLine, ...['B', 'X', 'C', 'F', 'R'].map(s => `${fetchLine}-${s}`)];

    async function tryInOrder() {
      for (const candidate of candidates) {
        const r = await fetch(`/api/data?matchup=${encodeURIComponent(fetchKey)}&line=${encodeURIComponent(candidate)}`);
        if (r.ok) {
          const d = await r.json();
          if (!cancelled) setSpotData(Array.isArray(d?.data) ? d.data : null);
          return;
        }
      }
      if (!cancelled) setSpotData(null);
    }

    async function fetchRaiseData() {
      // bluffVev on a fold row = the *other* player's raise EV. So route to the
      // file of whoever might raise next:
      //   hero facing villain's bet   → villain's fold file → hero's raise EV
      //   villain facing hero's bet   → hero's fold file    → villain's raise EV
      //   speculative bets follow the same pattern, swapping queryLine for the
      //   speculative '…-B' line so the fold sits under the hypothetical bet.
      const heroSide = heroIsAggressor || heroOnCheckBetFrontier;
      const heroFoldBase    = heroOnCheckBetFrontier    ? speculativeLine        : queryLine;
      const villainFoldBase = villainOnCheckBetFrontier ? villainSpeculativeLine : villainQueryLine;
      const foldBase       = heroSide ? heroFoldBase    : villainFoldBase;
      const foldMatchupKey = heroSide ? matchupKey      : villainMatchupKey;
      const foldKey = foldBase + 'F';
      const r = await fetch(`/api/data?matchup=${encodeURIComponent(foldMatchupKey)}&line=${encodeURIComponent(foldKey)}`);
      if (r.ok) {
        const d = await r.json();
        if (!cancelled) setRaiseSpotData(Array.isArray(d?.data) ? d.data : null);
      } else {
        if (!cancelled) setRaiseSpotData(null);
      }
    }

    tryInOrder().catch(() => { if (!cancelled) setSpotData(null); });
    fetchRaiseData().catch(() => { if (!cancelled) setRaiseSpotData(null); });
    return () => { cancelled = true; };
  }, [matchupKey, effectiveFetchLine, villainMatchupKey, villainQueryLine, villainSpeculativeLine, speculativeLine, villainIsAggressor, heroIsAggressor, heroOnCheckBetFrontier, villainOnCheckBetFrontier, queryLine, fetchSeq]);

  // Write state to URL whenever it changes
  useEffect(() => {
    const p = new URLSearchParams();
    p.set('ip', ipPos);
    p.set('oop', oopPos);
    p.set('pot', potType);
    p.set('player', playerType);
    p.set('hero', hero);
    if (chips.length) p.set('line', chips.join(''));
    // Only persist sizes for positions still in the line (stale entries are
    // pruned a render later, but filtering here keeps the URL consistent now).
    const sizeStr = Object.entries(sizes)
      .filter(([i]) => Number(i) < chips.length)
      .map(([i, v]) => `${i}x${v}`)
      .join('-');
    if (sizeStr) p.set('sizes', sizeStr);
    const boardStr = serializeBoard(board);
    if (boardStr) p.set('board', boardStr);
    window.history.replaceState(null, '', '?' + p.toString());
  }, [ipPos, oopPos, potType, playerType, hero, chips, sizes, board]);

  const handleUploadSuccess = () => setFetchSeq(s => s + 1);

  return (
    <div className="app no-topbar">
      <div className="page">
        <ConfigBar
          mode={mode}
          ipPos={ipPos} setIpPos={setIpPos}
          oopPos={oopPos} setOopPos={setOopPos}
          potType={potType} setPotType={setPotType}
          playerType={playerType} setPlayerType={setPlayerType}
          coverageSeq={fetchSeq}
        />

        <>
          <section className="line-card">
            <ActionTimeline
              ref={timelineRef}
              line={line} setLine={setLine}
              matchup={matchup} hero={hero}
              board={board} setBoard={setBoard}
              clearBoardOnReset={settings.clearBoardOnReset}
              chips={chips} setChips={setChips}
              sizes={sizes} setSizes={setSizes}
              riverSpots={riverSpots}
            />
          </section>

          <BoardCard board={board} setBoard={setBoard} />

          {!effectiveFetchLine ? (
            nonMarkerLine.length === 0 ? (
              <div className="empty-state">
                <div className="es-title">Build an action line</div>
                <div className="es-sub">Pick actions on the timeline above to see population frequencies and EV.</div>
              </div>
            ) : (
              <div className="empty-state">
                <div className="es-title">No data for this spot</div>
              </div>
            )
          ) : (
            <ResultsPane
              line={nonMarkerLine}
              hero={hero}
              matchup={matchup}
              filters={filters}
              board={board}
              setBoard={setBoard}
              spotData={spotData}
              raiseSpotData={raiseSpotData}
              betFoldData={betFoldData}
              onUpload={() => setUploadOpen(true)}
            />
          )}

          <div className="page-footer">
            <button className="ghost-btn" onClick={() => setUploadOpen(true)}>Upload JSON</button>
            <button className="ghost-btn" onClick={() => setCoverageOpen(true)}>Coverage</button>
            <button className="ghost-btn" onClick={() => setSettingsOpen(true)}>Settings</button>
          </div>
        </>
      </div>

      <TweaksPanel title="Tweaks">
        <TweakSection label="Display">
          <TweakRadio
            label="Density"
            value={tweaks.density}
            onChange={(v) => setTweak("density", v)}
            options={[
              { value: "compact", label: "Compact" },
              { value: "balanced", label: "Balanced" },
              { value: "spacious", label: "Spacious" },
            ]}
          />
          <TweakToggle
            label="Show opponent card"
            value={tweaks.showOpponentCard}
            onChange={(v) => setTweak("showOpponentCard", v)}
          />
        </TweakSection>
      </TweaksPanel>

      {uploadOpen && (
        <UploadModal
          mode={mode}
          onClose={() => setUploadOpen(false)}
          onSuccess={handleUploadSuccess}
        />
      )}

      {coverageOpen && (
        <CoverageModal mode={mode} onClose={() => setCoverageOpen(false)} onUploaded={handleUploadSuccess} />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          setSetting={setSetting}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
