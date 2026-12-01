import { describeHex } from './colourConversion';
import type { Oklch } from './oklchSeasons';

/**
 * Luminance-decoupled OKLab recolouring (opt-in "strict" engine).
 *  1. white-balance estimate from the unmasked scene (neutral-ish pixels, else gray-world),
 *  2. chroma stripping of the garment (a=b=0) so only its L survives as a shading map,
 *  3. trimmed-median (5 % each side) L remap onto the target L without crushing shadows / clipping highlights,
 *  4. gamut-safe a/b injection: reduce C at constant L and h until the colour fits sRGB.
 */
export const lut = (() => { const t = new Float32Array(256); for (let i = 0; i < 256; i++) { const c = i / 255; t[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; } return t; })();
export const enc = (c: number) => { const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(v * 255))); };
export const rgbToOklab = (R: number, G: number, B: number): [number, number, number] => {
  const l_ = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m_ = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s_ = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_, 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_, 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_];
};
export const linRgb = (L: number, A: number, B: number): [number, number, number] => {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
};
export const inGamut = (L: number, A: number, B: number) => { const [r, g, b] = linRgb(L, A, B); const e = 1e-4; return r >= -e && r <= 1 + e && g >= -e && g <= 1 + e && b >= -e && b <= 1 + e; };
/** Largest C <= cWanted that fits sRGB at (L, h) – binary search at constant L and h. */
export function maxGamutChroma(L: number, hDeg: number, cWanted: number): number {
  const hr = (hDeg * Math.PI) / 180, ca = Math.cos(hr), sa = Math.sin(hr);
  if (inGamut(L, cWanted * ca, cWanted * sa)) return cWanted;
  let lo = 0, hi = cWanted;
  for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; if (inGamut(L, mid * ca, mid * sa)) lo = mid; else hi = mid; }
  return lo;
}

export function trimmedMedian(v: ArrayLike<number>, trim = 0.05): number {
  const a = Array.from(v as ArrayLike<number>).sort((x, y) => x - y); if (!a.length) return NaN;
  const lo = Math.floor(a.length * trim), hi = Math.max(lo + 1, a.length - lo), mid = lo + Math.floor((hi - lo) / 2);
  return a[mid];
}
const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/** Estimate the scene's colour cast (a,b offset of what should be neutral). */
export function estimateCast(d: Uint8ClampedArray, mask: Float32Array | null): { a: number; b: number; method: 'neutral' | 'gray-world' } {
  const as: number[] = [], bs: number[] = [], allA: number[] = [], allB: number[] = [];
  for (let k = 0; k < d.length / 4; k++) {
    if (mask && mask[k] > 0.05) continue;
    const [L, a, b] = rgbToOklab(lut[d[k * 4]], lut[d[k * 4 + 1]], lut[d[k * 4 + 2]]);
    if (L < 0.12 || L > 0.97) continue; // ignore deep shadow / clipped highlight
    allA.push(a); allB.push(b);
    if (Math.hypot(a, b) < 0.03) { as.push(a); bs.push(b); }
  }
  if (as.length > 200) return { a: trimmedMedian(as), b: trimmedMedian(bs), method: 'neutral' };
  if (allA.length > 50) return { a: trimmedMedian(allA, 0.1) * 0.5, b: trimmedMedian(allB, 0.1) * 0.5, method: 'gray-world' }; // half-strength so skin-dominated scenes are not over-corrected
  return { a: 0, b: 0, method: 'gray-world' };
}

export interface StrictRender { image: ImageData; /** median OKLCH of the fully-recoloured garment pixels, measured on the 8-bit output */ median: Oklch; target: Oklch }
export interface StrictPrep { apply: (toHex: string) => StrictRender; cast: { a: number; b: number; method: string } }

export function medianOklchOf(img: ImageData, mask: Float32Array, minW = 0.9): Oklch {
  const Ls: number[] = [], As: number[] = [], Bs: number[] = [], d = img.data;
  for (let k = 0; k < mask.length; k++) if (mask[k] >= minW) { const [L, a, b] = rgbToOklab(lut[d[k * 4]], lut[d[k * 4 + 1]], lut[d[k * 4 + 2]]); Ls.push(L); As.push(a); Bs.push(b); }
  const L = trimmedMedian(Ls), a = trimmedMedian(As), b = trimmedMedian(Bs);
  return { L, C: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
}

export function prepareStrictRecolour(src: ImageData, mask: Float32Array): StrictPrep {
  const W = src.width, H = src.height, N = W * H, d = src.data;
  const cast = estimateCast(d, mask);
  // garment shading map: L only (chroma stripped). The cast removal only matters for neutrals outside the garment, so a/b are discarded here.
  const L = new Float32Array(N); const gl: number[] = [];
  for (let k = 0; k < N; k++) { const o = rgbToOklab(lut[d[k * 4]], lut[d[k * 4 + 1]], lut[d[k * 4 + 2]]); L[k] = o[0]; if (mask[k] >= 0.5) gl.push(o[0]); }
  const sorted = [...gl].sort((a, b) => a - b);
  const Lm = gl.length ? trimmedMedian(gl) : 0.5, p05 = sorted.length ? quantile(sorted, 0.05) : Lm, p95 = sorted.length ? quantile(sorted, 0.95) : Lm;

  return {
    cast,
    apply(toHex: string) {
      const t = describeHex(toHex).oklch, target: Oklch = { L: t.L, C: t.C, h: ((t.h % 360) + 360) % 360 };
      // linear L remap about the median; shrink contrast only as far as needed to keep the 5–95 % range inside [0.02, 0.995]
      let s = 1;
      const up = p95 - Lm, dn = Lm - p05;
      if (up > 1e-4 && target.L + up > 0.995) s = Math.min(s, Math.max(0.15, (0.995 - target.L) / up));
      if (dn > 1e-4 && target.L - dn < 0.02) s = Math.min(s, Math.max(0.15, (target.L - 0.02) / dn));
      const hr = (target.h * Math.PI) / 180, ca = Math.cos(hr), sa = Math.sin(hr);
      // max-chroma cache keyed by quantised L (constant h): the binary search runs once per level
      const cache = new Map<number, number>();
      const out = new ImageData(W, H), o = out.data;
      for (let k = 0; k < N; k++) {
        const i = k * 4, w = mask[k];
        if (w <= 0.003) { o[i] = d[i]; o[i + 1] = d[i + 1]; o[i + 2] = d[i + 2]; o[i + 3] = d[i + 3]; continue; }
        const Lp = Math.min(0.995, Math.max(0.01, target.L + (L[k] - Lm) * s));
        const q = Math.round(Lp * 1024);
        let c = cache.get(q); if (c === undefined) { c = maxGamutChroma(q / 1024, target.h, target.C); cache.set(q, c); }
        const [r, g, b] = linRgb(Lp, c * ca, c * sa);
        const R = enc(r), G = enc(g), B = enc(b);
        o[i] = Math.round(d[i] * (1 - w) + R * w); o[i + 1] = Math.round(d[i + 1] * (1 - w) + G * w); o[i + 2] = Math.round(d[i + 2] * (1 - w) + B * w); o[i + 3] = d[i + 3];
      }
      return { image: out, median: medianOklchOf(out, mask), target };
    },
  };
}
