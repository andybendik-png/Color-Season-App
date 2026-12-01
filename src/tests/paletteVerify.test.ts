import { describe, it, expect } from 'vitest';
import { SEASONS } from '../data/seasons';
import { verifyPalette } from '../engine/paletteVerify';
import { analyseHex, simpleVerdict } from '../engine/seasonalMatching';

describe('verifyPalette', () => {
  for (const s of SEASONS) {
    it(`${s.name}: every kept colour passes the season check and enough remain`, () => {
      const r = verifyPalette(s.palette.map(([name, hex]) => ({ name, hex })), s.id);
      expect(r.verified.length).toBeGreaterThanOrEqual(40);
      for (const v of r.verified) expect(simpleVerdict(analyseHex(v.hex, s.id)).level).not.toBe('no');
      for (const v of r.rejected) expect(simpleVerdict(analyseHex(v.hex, s.id)).level).toBe('no');
    });
  }
});
