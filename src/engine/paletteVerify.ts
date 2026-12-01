import { analyseHex, simpleVerdict } from './seasonalMatching';
import type { Swatch } from './recolour';
import type { SubSeasonId } from '../data/types';

export interface VerifiedSwatch extends Swatch { verdict: 'fit' | 'close' }
export interface PaletteCheck { verified: VerifiedSwatch[]; rejected: Swatch[] }

const memo = new Map<string, PaletteCheck>();

/**
 * Double-check every generated colour (name + HEX) against the target season with the same engine that judges
 * photos. Colours that do not come out as "fit" or "close" are rejected so the generator draws replacements
 * from the colours that do. If fewer than `minKeep` survive, the best-ranked ones are kept instead.
 */
export function verifyPalette(palette: Swatch[], seasonId: SubSeasonId, minKeep = 6): PaletteCheck {
  const key = `${seasonId}|${palette.map((p) => p.hex).join('')}`;
  const hit = memo.get(key); if (hit) return hit;
  const verified: VerifiedSwatch[] = [], rejected: Swatch[] = [];
  const scored: { s: Swatch; rank: number }[] = [];
  for (const s of palette) {
    const a = analyseHex(s.hex, seasonId);
    const v = simpleVerdict(a);
    scored.push({ s, rank: a.primary.result.rankingDistance });
    if (v.level === 'no') rejected.push(s); else verified.push({ ...s, verdict: v.level });
  }
  if (verified.length < minKeep) {
    scored.sort((x, y) => x.rank - y.rank);
    const keep = new Set(scored.slice(0, minKeep).map((x) => x.s.hex));
    const out: PaletteCheck = { verified: palette.filter((p) => keep.has(p.hex)).map((p) => ({ ...p, verdict: 'close' as const })), rejected: palette.filter((p) => !keep.has(p.hex)) };
    memo.set(key, out); return out;
  }
  const out = { verified, rejected }; memo.set(key, out); return out;
}
