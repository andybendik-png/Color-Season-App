import { describe, expect, it } from 'vitest';
import { SEASONS } from '../data/seasons';
import { SEASON_SPECS, SEASON_ALIASES, checkGates, gatePalette, hexToOklch } from '../engine/oklchSeasons';
import { prepareStrictRecolour } from '../engine/strictRecolour';
import { scoreHex, sortGarments, type SubjectFeatures } from '../engine/faceGarmentRanking';
import { describeHex } from '../engine/colourConversion';
import { deltaE2000 } from '../engine/deltaE';

// node has no ImageData; a minimal stand-in is enough for the pixel maths
if (typeof (globalThis as { ImageData?: unknown }).ImageData === 'undefined') {
  (globalThis as unknown as { ImageData: unknown }).ImageData = class { data: Uint8ClampedArray; constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); } };
}
const pal = (id: string) => SEASONS.find((s) => s.id === id)!.palette.map(([name, hex]) => ({ name, hex }));
const ids = SEASONS.map((s) => s.id);

describe('season specs', () => {
  it('covers all 12 seasons and the prompt aliases', () => {
    expect(ids.length).toBe(12);
    for (const id of ids) expect(SEASON_SPECS[id]).toBeDefined();
    expect(SEASON_ALIASES['cool-summer']).toBe('true-summer');
    expect(new Set(Object.values(SEASON_ALIASES)).size).toBe(12);
  });
  it('Soft Summer matches the prompt example', () => {
    const s = SEASON_SPECS['soft-summer'];
    expect(checkGates(s, { L: 0.7, C: 0.05, h: 80 }).ok).toBe(false);   // yellow/olive hue with chroma
    expect(checkGates(s, { L: 0.7, C: 0.11, h: 250 }).ok).toBe(false);  // C > 0.105
    expect(checkGates(s, { L: 0.85, C: 0.06, h: 250 }).ok).toBe(false); // L>0.80 ⇒ C<=0.055
    expect(checkGates(s, { L: 0.38, C: 0.07, h: 250 }).ok).toBe(false); // L<0.42 ⇒ C<=0.065
    expect(checkGates(s, { L: 0.95, C: 0.02, h: 250 }).ok).toBe(false); // L>0.91
    expect(checkGates(s, { L: 0.6, C: 0.06, h: 250 }).ok).toBe(true);
  });
  it('closes the warm brown / cocoa leak in cool seasons', () => {
    const cool = ['soft-summer', 'light-summer', 'true-summer', 'deep-winter', 'true-winter', 'bright-winter'] as const;
    for (const id of cool) {
      expect(checkGates(SEASON_SPECS[id], { L: 0.40, C: 0.02, h: 25 }).ok, `${id} cocoa`).toBe(false);
      expect(checkGates(SEASON_SPECS[id], { L: 0.30, C: 0.012, h: 40 }).ok, `${id} espresso`).toBe(false);
      expect(checkGates(SEASON_SPECS[id], { L: 0.60, C: 0.015, h: 125 }).ok, `${id} moss/grey-olive`).toBe(false);
    }
    expect(checkGates(SEASON_SPECS['soft-summer'], { L: 0.45, C: 0.02, h: 185 }).ok).toBe(false); // dark teal-green neutral
    expect(checkGates(SEASON_SPECS['soft-summer'], { L: 0.40, C: 0.02, h: 260 }).ok).toBe(true);  // slate
    expect(checkGates(SEASON_SPECS['soft-summer'], { L: 0.42, C: 0.02, h: 330 }).ok).toBe(true);  // cool plum-taupe
  });
  it('contrast bands follow the requested tiers', () => {
    const r = (id: string) => SEASON_SPECS[id as keyof typeof SEASON_SPECS].targetContrastRange;
    expect(r('soft-summer')).toEqual([0.14, 0.34]);
    expect(r('light-summer')).toEqual([0.08, 0.26]); expect(r('light-spring')).toEqual([0.08, 0.26]);
    expect(r('true-summer')).toEqual([0.22, 0.44]); expect(r('true-autumn')).toEqual([0.22, 0.44]);
    for (const id of ['deep-winter', 'true-winter', 'bright-winter', 'bright-spring', 'deep-autumn']) expect(r(id)).toEqual([0.32, 0.60]);
  });
  it('cool seasons reject warm hues, warm seasons reject cool hues', () => {
    expect(checkGates(SEASON_SPECS['true-winter'], { L: 0.6, C: 0.15, h: 55 }).ok).toBe(false);
    expect(checkGates(SEASON_SPECS['true-autumn'], { L: 0.5, C: 0.12, h: 290 }).ok).toBe(false);
  });
});

describe.each(ids)('%s', (id) => {
  const spec = SEASON_SPECS[id];
  const { passed, failed } = gatePalette(spec, pal(id));
  it('keeps a usable palette and every kept swatch passes its gates', () => {
    expect(passed.length).toBeGreaterThanOrEqual(30);
    for (const p of passed) expect(checkGates(spec, hexToOklch(p.hex)).ok, `${p.name} ${p.hex}`).toBe(true);
    for (const f of failed) expect(f.violations.length).toBeGreaterThan(0);
  });

  it('rendered garment median hits the target (ΔE_OK ≤ 0.02, ΔE2000 ≤ 2.5) and stays out of banned hue zones', () => {
    // synthetic shirt: shaded mid-grey-blue fabric with folds, on a neutral background
    const W = 60, H = 60, src = new ImageData(W, H), mask = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = y * W + x, inside = x > 8 && x < 52 && y > 6 && y < 54, shade = 0.55 + 0.35 * Math.sin(x / 4) * Math.cos(y / 6) + 0.1 * (x / W);
      const v = inside ? [90 * shade + 40, 110 * shade + 40, 150 * shade + 40] : [200, 200, 205];
      src.data.set([...v.map((q) => Math.max(0, Math.min(255, q))), 255], k * 4); mask[k] = inside ? 1 : 0;
    }
    const prep = prepareStrictRecolour(src, mask);
    for (const p of passed) {
      const r = prep.apply(p.hex), t = describeHex(p.hex);
      const tgt = t.oklab; const med = r.median;
      const mA = med.C * Math.cos((med.h * Math.PI) / 180), mB = med.C * Math.sin((med.h * Math.PI) / 180);
      const dOk = Math.hypot(med.L - tgt.L, mA - tgt.a, mB - tgt.b);
      expect(dOk, `${p.name} ${p.hex} ΔE_OK`).toBeLessThanOrEqual(0.02);
      // ΔE2000 on the median colour
      const rgb = medianToHex(med); expect(deltaE2000(describeHex(rgb).lab, t.lab), `${p.name} ΔE2000`).toBeLessThanOrEqual(2.5);
      for (const z of spec.bannedHueZones) {
        // 8-bit quantisation moves hue by up to ~1.5° at high chroma, so the zone is shrunk by that at its edges
        const hh = med.h, a0 = z.hMin + 1.5, b0 = z.hMax - 1.5, inZ = (z.belowL === undefined || med.L < z.belowL) && (a0 <= b0 ? hh >= a0 && hh <= b0 : hh >= a0 || hh <= b0);
        if (inZ) expect(med.C, `${p.name} drifted into banned zone`).toBeLessThanOrEqual(z.maxAllowedC + 0.006);
      }
    }
  });
});

import { oklchToOklab, oklabToLinearRgb, linearToSrgb, srgbToHex } from '../engine/colourConversion';
function medianToHex(o: { L: number; C: number; h: number }) {
  const lab = oklchToOklab({ L: o.L, C: o.C, h: o.h }); const rgb = linearToSrgb(oklabToLinearRgb(lab)).map((v) => Math.max(0, Math.min(1, v))) as [number, number, number];
  return srgbToHex(rgb);
}

describe('Face-to-Garment ranking archetypes', () => {
  const skin = (L: number, C = 0.05) => ({ L, C, h: 60 });
  const A: Record<string, SubjectFeatures> = {
    lowContrast: { skin: skin(0.86), hairL: 0.8, deltaLUser: 0.06, source: 't' },
    mediumContrast: { skin: skin(0.7), hairL: 0.38, deltaLUser: 0.32, source: 't' },
    highContrast: { skin: skin(0.88), hairL: 0.2, deltaLUser: 0.68, source: 't' },
    deepSkinBlackHair: { skin: skin(0.42, 0.06), hairL: 0.2, deltaLUser: 0.22, source: 't' },
  };
  const meanDL = (id: string, s: SubjectFeatures) => {
    const spec = SEASON_SPECS[id as keyof typeof SEASON_SPECS], g = gatePalette(spec, pal(id)).passed;
    const top = sortGarments(g, 'match', spec, s).slice(0, 8);
    return top.reduce((a, c) => a + Math.abs(hexToOklch(c.hex).L - s.skin.L), 0) / top.length;
  };
  it.each(ids)('%s: higher-contrast people get higher-contrast garments at the top', (id) => {
    expect(meanDL(id, A.lowContrast)).toBeLessThan(meanDL(id, A.highContrast) + 1e-9);
  });
  it.each(ids)('%s: low-contrast subjects are not ranked washed-out colours first', (id) => {
    const spec = SEASON_SPECS[id as keyof typeof SEASON_SPECS], g = gatePalette(spec, pal(id)).passed;
    const ranked = sortGarments(g, 'match', spec, A.mediumContrast), best = ranked[0], worst = ranked[ranked.length - 1];
    expect(scoreHex(spec, best.hex, A.mediumContrast).total).toBeGreaterThan(scoreHex(spec, worst.hex, A.mediumContrast).total);
    // washed-out colours (|ΔL to skin| < 0.06) never beat the best non-washed one
    const wash = (h: string) => Math.abs(hexToOklch(h).L - A.mediumContrast.skin.L) < 0.06;
    expect(wash(best.hex)).toBe(false);
  });
  it('deep skin / black hair gets a lighter-than-skin top pick in a light-capable season', () => {
    const spec = SEASON_SPECS['true-winter'], g = gatePalette(spec, pal('true-winter')).passed;
    const top = sortGarments(g, 'match', spec, A.deepSkinBlackHair)[0];
    expect(Math.abs(hexToOklch(top.hex).L - 0.42)).toBeGreaterThan(0.06);
  });
  it('a high-contrast person does not bury Soft Summer midtone staples under dark colours', () => {
    const spec = SEASON_SPECS['soft-summer'], g = gatePalette(spec, pal('soft-summer')).passed, ranked = sortGarments(g, 'match', spec, A.highContrast);
    const top10 = ranked.slice(0, 10).map((x) => hexToOklch(x.hex).L);
    expect(top10.every((L) => L >= 0.38 && L <= 0.8)).toBe(true);
    const rankOf = (n: string) => ranked.findIndex((x) => x.name === n);
    for (const n of ['Dusty Blue', 'Lavender Grey']) expect(rankOf(n), n).toBeGreaterThanOrEqual(0), expect(rankOf(n), n).toBeLessThan(ranked.length * 0.75);
  });
  it('sorting modes order correctly and scores are 0..100', () => {
    const spec = SEASON_SPECS['soft-summer'], g = gatePalette(spec, pal('soft-summer')).passed;
    const light = sortGarments(g, 'light', spec, A.mediumContrast).map((x) => hexToOklch(x.hex).L);
    for (let i = 1; i < light.length; i++) expect(light[i]).toBeLessThanOrEqual(light[i - 1] + 1e-9);
    for (const x of g) { const t = scoreHex(spec, x.hex, A.mediumContrast).total; expect(t).toBeGreaterThanOrEqual(0); expect(t).toBeLessThanOrEqual(100); }
  });
});
