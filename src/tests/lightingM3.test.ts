import { describe, expect, it } from 'vitest';
import { LIGHT_PRESETS, DEFAULT_D, cat16Matrix, clampD, compressGamut, encode, lightSetup, relightEncoded, relightLinear, whiteXYZ, coeffAt, reflectance, BANDS, type IlluminantId } from '../engine/lighting/spectral';
import { SPD, CMF_XYZ, WAVELENGTHS } from '../engine/lighting/spectralData';

const lin = (e: number) => (e <= 0.04045 ? e / 12.92 : ((e + 0.055) / 1.055) ** 2.4);
const Y = (p: number[]) => 0.2126729 * p[0] + 0.7151522 * p[1] + 0.072175 * p[2];
// deterministic sample grid over the encoded cube incl. edges
const SAMPLES: [number, number, number][] = [];
for (const r of [0, 0.1, 0.3, 0.5, 0.75, 1]) for (const g of [0, 0.1, 0.3, 0.5, 0.75, 1]) for (const b of [0, 0.1, 0.3, 0.5, 0.75, 1]) SAMPLES.push([r, g, b]);
const GREYS = Array.from({ length: 33 }, (_, i) => i / 32);

describe('M3 data integrity', () => {
  it('has 31 bands 400-700 and real CIE tables', () => {
    expect(WAVELENGTHS.length).toBe(31); expect(WAVELENGTHS[0]).toBe(400); expect(WAVELENGTHS[30]).toBe(700);
    expect(CMF_XYZ.length).toBe(93);
    expect(SPD.D65[16]).toBeCloseTo(100, 0); // CIE D65 is normalised to 100 at 560 nm
  });
  it('illuminant whites have the right chromaticity', () => {
    const xy = (id: IlluminantId) => { const w = whiteXYZ(id), s = w[0] + w[1] + w[2]; return [w[0] / s, w[1] / s]; };
    expect(xy('D65')[0]).toBeCloseTo(0.3127, 2); expect(xy('D65')[1]).toBeCloseTo(0.329, 2);
    expect(xy('A')[0]).toBeCloseTo(0.4476, 2); expect(xy('A')[1]).toBeCloseTo(0.4074, 2);
    expect(xy('D50')[0]).toBeCloseTo(0.3457, 2);
  });
  it('JH reflectances are physical (0..1) everywhere on the grid', () => {
    for (const s of SAMPLES) { const c = coeffAt(...s); for (let k = 0; k < BANDS; k++) { const R = reflectance(c, k); expect(R).toBeGreaterThanOrEqual(0); expect(R).toBeLessThanOrEqual(1); } }
  });
});

describe('M3 lighting math (CPU reference of the shader)', () => {
  it('D65 -> D65 is an exact identity (max_error < 1e-4)', () => {
    const s = lightSetup('D65', DEFAULT_D); let maxErr = 0;
    for (const p of SAMPLES) { const o = relightEncoded(p, s); for (let i = 0; i < 3; i++) maxErr = Math.max(maxErr, Math.abs(o[i] - p[i])); }
    expect(maxErr).toBeLessThan(1e-4);
  });
  it('CAT16 with D=1 maps the illuminant white exactly onto D65 white; D=0.5 leaves a cast', () => {
    const wA = whiteXYZ('A'), wD = whiteXYZ('D65'), m = cat16Matrix('A', 1);
    const out = [0, 1, 2].map((r) => m[r * 3] * wA[0] + m[r * 3 + 1] * wA[1] + m[r * 3 + 2] * wA[2]);
    for (let i = 0; i < 3; i++) expect(out[i]).toBeCloseTo(wD[i], 6);
    const half = cat16Matrix('A', 0.5), o2 = [0, 1, 2].map((r) => half[r * 3] * wA[0] + half[r * 3 + 1] * wA[1] + half[r * 3 + 2] * wA[2]);
    expect(Math.abs(o2[2] - wD[2])).toBeGreaterThan(0.02);
  });
  it('D slider is clamped to 0.5-1.0 with default 0.75', () => { expect(DEFAULT_D).toBe(0.75); expect(clampD(0.1)).toBe(0.5); expect(clampD(3)).toBe(1); });
  it.each(['A', 'LED-B3'] as IlluminantId[])('%s: grey ramp luminance is strictly monotonic and white stays near white', (id) => {
    const s = lightSetup(id, DEFAULT_D); let prev = -1;
    for (const g of GREYS) { const o = relightEncoded([g, g, g], s), y = Y(o.map(lin)); expect(y).toBeGreaterThan(prev - 1e-12); prev = y; }
    const w = relightLinear([1, 1, 1], s); expect(Y(w)).toBeGreaterThan(0.95); expect(Y(w)).toBeLessThan(1.05);
    // luminance preserved for mid-grey within 5 %
    const m = relightLinear([0.2, 0.2, 0.2], s); expect(Math.abs(Y(m) / 0.2 - 1)).toBeLessThan(0.05);
  });
  it('warm light shifts white warm (R>B) and the shift grows as D falls', () => {
    const w = (D: number) => { const o = relightLinear([1, 1, 1], lightSetup('A', D)); return o[0] - o[2]; };
    expect(w(0.5)).toBeGreaterThan(w(0.75)); expect(w(0.75)).toBeGreaterThan(w(1)); expect(w(0.75)).toBeGreaterThan(0.02);
    expect(Math.abs(w(1))).toBeLessThan(0.02);
  });
  it.each(['A', 'LED-B3', 'D50'] as IlluminantId[])('%s: zero NaN and zero out-of-range channels after output, for every D', (id) => {
    for (const D of [0.5, 0.75, 1]) { const s = lightSetup(id, D);
      for (const p of SAMPLES) { const o = relightEncoded(p, s); for (const v of o) { expect(Number.isNaN(v)).toBe(false); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); } } }
  });
  it('gamut handling compresses chroma toward grey instead of clipping channels independently', () => {
    const r = compressGamut([1.3, 0.2, -0.1]); expect(r.compressed).toBe(true);
    expect(Math.abs(Y(r.rgb) - Y([1.3, 0.2, -0.1]))).toBeLessThan(1e-6); // luminance kept
    expect(r.rgb[0]).toBeGreaterThan(r.rgb[1]); // hue ordering kept
    expect(compressGamut([0.2, 0.4, 0.6]).compressed).toBe(false);
  });
  it('is not a naive RGB tint: saturated and neutral colours move differently', () => {
    const s = lightSetup('A', 0.75), grey = relightLinear([0.3, 0.3, 0.3], s), blue = relightLinear([0.05, 0.1, 0.6], s);
    const gRatio = grey[2] / grey[0], bRatio = blue[2] / (0.6 / 0.05 * blue[0]); // not equal scale factors per channel
    expect(Math.abs(grey[0] / 0.3 - blue[0] / 0.05)).toBeGreaterThan(0.01); expect(gRatio).toBeGreaterThan(0); expect(bRatio).toBeGreaterThan(0);
  });
  it('encode/lin round trip', () => { for (const v of [0, 0.01, 0.5, 1]) expect(lin(encode(v))).toBeCloseTo(v, 6); });
  it('presets cover the four required lights', () => { expect(LIGHT_PRESETS.map((p) => p.id)).toEqual(['D65', 'A', 'LED-B3', 'D50']); });
});
