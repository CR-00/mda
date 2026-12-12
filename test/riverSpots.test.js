import { describe, it, expect } from 'vitest';
import { lineToChips, riverSpotsForPlayer, lineLabel } from '../lib/riverSpots';
import { deriveQueryLine } from '../lib/spotMatch';
import { shortlistFor } from '../lib/shortlist';

const NAMES = { x: 'check', b: 'bet', c: 'call', f: 'fold', r: 'raise' };
const STREETS = ['flop', 'turn', 'river'];

// Same street/actor rules as the action tree.
function toActions(chips) {
  const out = [];
  let street = 0, actor = 'OOP', prev = null;
  for (const ch of chips) {
    out.push({ street: STREETS[street], actor, action: NAMES[ch] });
    if (ch === 'c' || ch === 'f' || (ch === 'x' && prev === 'x')) { street++; actor = 'OOP'; prev = null; }
    else { actor = actor === 'OOP' ? 'IP' : 'OOP'; prev = ch; }
  }
  return { actions: out, street, actor };
}

describe('lineToChips', () => {
  it('fills the villain replies', () => {
    expect(lineToChips('B-B-B', false).join('')).toBe('xbcxbcx');
    expect(lineToChips('X-C-F', false).join('')).toBe('xxbcb');
    expect(lineToChips('XC-XC-XF', true).join('')).toBe('xbcxbcxb');
    expect(lineToChips('X-X-B', true).join('')).toBe('xxxx');
  });

  const keys = ['BB_vs_LP_srp_fish', 'SB_vs_BB_srp_reg', 'Blinds_vs_LP_3bp_reg'];
  for (const base of keys) {
    for (const [persp, heroIsOop] of [['ip', false], ['oop', true]]) {
      it(`round-trips every ${base}_${persp} shortlisted line`, () => {
        for (const code of shortlistFor(`${base}_${persp}`)) {
          const chips = lineToChips(code, heroIsOop);
          const { street, actor } = toActions(chips);
          const hero = heroIsOop ? 'OOP' : 'IP';
          expect(street, code).toBe(2);
          expect(actor, code).toBe(hero);
          const last = code.slice(-1).toLowerCase();
          expect(deriveQueryLine(toActions([...chips, last]).actions, hero), code).toBe(code);
        }
      });
    }
  }
});

describe('riverSpotsForPlayer', () => {
  it('lists each decision point once, labelled by the player\'s line', () => {
    const spots = riverSpotsForPlayer('BB_vs_LP_srp_reg_ip', false);
    const ids = spots.map(s => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(spots.find(s => s.id === 'xbcxbcx').label).toBe('B-B');
    expect(spots.find(s => s.id === 'xbcxbcb').label).toBe('B-B vs bet');
  });

  it('labels OOP lines', () => {
    expect(lineLabel('XC-XC-XF')).toBe('XC-XC-X vs bet');
    expect(lineLabel('XC-XC-B')).toBe('XC-XC');
    expect(lineLabel('X-X-B')).toBe('X-X');
  });
});
