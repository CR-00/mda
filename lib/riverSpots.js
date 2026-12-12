import { shortlistFor } from './shortlist';

// River-spot shortcuts for the action tree: every river decision point behind a
// tracked (shortlisted) river line, as the chips ('x','b','c','f','r') that lead
// up to it. Picking one fills the tree so the river decision is the next action.

// Chips for one street of a hero line segment (e.g. "XC"), with the villain's
// replies filled in. `final`: stop before hero's last letter (the river decision).
function streetChips(letters, heroIsOop, final) {
  const out = [];
  // IP acts second: OOP checked if IP's first action is a check/bet, else OOP bet.
  if (!heroIsOop) out.push('XB'.includes(letters[0]) ? 'x' : 'b');
  const upTo = final ? letters.length - 1 : letters.length;
  for (let i = 0; i < upTo; i++) {
    const l = letters[i];
    out.push(l.toLowerCase());
    const more = i + 1 < letters.length;
    if (l === 'X') {
      // OOP check: villain bets if hero acts again, else checks back.
      // IP check closes the street.
      if (heroIsOop) out.push(more ? 'b' : 'x');
    } else if (l === 'B' || l === 'R') {
      out.push(more ? 'r' : 'c');
    }
  }
  return out;
}

// Chips leading to the hero's river decision for a river line code, e.g.
// lineToChips('B-B-B', false) -> x b c x b c x (IP to act on the river).
export function lineToChips(code, heroIsOop) {
  const streets = code.split('-');
  if (streets.length !== 3) return null;
  return streets.flatMap((s, i) => streetChips(s, heroIsOop, i === 2));
}

// A player's line up to their river decision, e.g. "B-B" (checked to on the
// river) or "XC-XC-X vs bet" (checked, now facing a bet).
export function lineLabel(code) {
  const prefix = code.slice(0, -1).replace(/-$/, '');
  const last = code.slice(-1);
  const facing = 'CFR'.includes(last);
  return facing ? `${prefix} vs bet` : prefix;
}

// River decision points for one player, from that player's tracked lines:
// [{ id, label, chips }], one per decision point, in shortlist order.
export function riverSpotsForPlayer(dataKey, heroIsOop) {
  const seen = new Map();
  for (const code of shortlistFor(dataKey)) {
    const chips = lineToChips(code, heroIsOop);
    if (!chips) continue;
    const id = chips.join('');
    if (!seen.has(id)) seen.set(id, { id, label: lineLabel(code), chips });
  }
  return [...seen.values()];
}
