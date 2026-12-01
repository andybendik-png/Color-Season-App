/**
 * Post-VTON truth locks. A generative try-on may drift the face, hair and garment colour; these deterministic passes put the truth back.
 *  1. identityLock: alpha-composite the untouched original face ∪ hair back (protection mask). Where the mask is 1 the output equals the input exactly.
 *  2. colourLock : variance-gated OKLab (a,b) shift of the tried-on garment to the target median. Luminance is never touched; out-of-gamut pixels
 *     keep their lightness and hue and lose only chroma. Patterned garments (chroma IQR >= 0.025) are skipped: one global shift would flatten them.
 */
import type { Oklch } from '../oklchSeasons';
import { enc, inGamut, linRgb, lut, maxGamutChroma, rgbToOklab, trimmedMedian } from '../strictRecolour';

export const CHROMA_IQR_LIMIT = 0.025;
export const DELTA_E_TRIGGER = 0.015;

export function identityLock(original: ImageData, rendered: ImageData, protection: Float32Array): ImageData {
  if (original.width !== rendered.width || original.height !== rendered.height) throw new Error('identityLock: size mismatch');
  const out = new ImageData(rendered.width, rendered.height), n = rendered.width * rendered.height;
  for (let k = 0; k < n; k++) {
    const m = protection[k], i = k * 4;
    for (let c = 0; c < 3; c++) out.data[i + c] = m >= 1 ? original.data[i + c] : m <= 0 ? rendered.data[i + c] : Math.round(original.data[i + c] * m + rendered.data[i + c] * (1 - m));
    out.data[i + 3] = 255;
  }
  return out;
}

const quantile = (s: ArrayLike<number>, q: number) => s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * q)))];
export interface GarmentStats { L: number; a: number; b: number; chromaIQR: number; pixels: number }

/** Median OKLab and chroma IQR over mask >= 0.5 pixels (sampled with a stride so large images stay fast). */
export function garmentStats(img: ImageData, mask: ArrayLike<number>): GarmentStats | null {
  const n = img.width * img.height; let total = 0; for (let k = 0; k < n; k++) if (mask[k] >= 0.5) total++;
  if (total < 30) return null;
  const stride = Math.max(1, Math.floor(total / 30000)), L: number[] = [], A: number[] = [], B: number[] = [], C: number[] = [];
  for (let k = 0, s = 0; k < n; k++) if (mask[k] >= 0.5 && s++ % stride === 0) { const o = rgbToOklab(lut[img.data[k * 4]], lut[img.data[k * 4 + 1]], lut[img.data[k * 4 + 2]]); L.push(o[0]); A.push(o[1]); B.push(o[2]); C.push(Math.hypot(o[1], o[2])); }
  const sorted = Float64Array.from(C).sort();
  return { L: trimmedMedian(L, 0), a: trimmedMedian(A, 0), b: trimmedMedian(B, 0), chromaIQR: quantile(sorted, 0.75) - quantile(sorted, 0.25), pixels: total };
}
export const deltaEOk = (a: { L: number; a: number; b: number }, b: { L: number; a: number; b: number }) => Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
export const oklchToLab = (o: Oklch) => ({ L: o.L, a: o.C * Math.cos((o.h * Math.PI) / 180), b: o.C * Math.sin((o.h * Math.PI) / 180) });

export interface ColourLockResult { image: ImageData; applied: boolean; skipped: 'patterned' | 'within-tolerance' | 'no-garment' | null; chromaIQR: number; deltaBefore: number; deltaAfter: number }

export function colourLock(rendered: ImageData, mask: ArrayLike<number>, target: Oklch, iterations = 3): ColourLockResult {
  const t = oklchToLab(target), s0 = garmentStats(rendered, mask);
  if (!s0) return { image: rendered, applied: false, skipped: 'no-garment', chromaIQR: 0, deltaBefore: 0, deltaAfter: 0 };
  const before = deltaEOk(s0, t);
  if (s0.chromaIQR >= CHROMA_IQR_LIMIT) return { image: rendered, applied: false, skipped: 'patterned', chromaIQR: s0.chromaIQR, deltaBefore: before, deltaAfter: before };
  if (before <= DELTA_E_TRIGGER) return { image: rendered, applied: false, skipped: 'within-tolerance', chromaIQR: s0.chromaIQR, deltaBefore: before, deltaAfter: before };
  let cur = rendered, stats: GarmentStats = s0;
  // The shift is measured on the 8-bit result and repeated (gamut clipping / rounding can leave a residual), never touching L.
  for (let it = 0; it < iterations && deltaEOk(stats, t) > DELTA_E_TRIGGER * 0.5; it++) {
    const da = t.a - stats.a, db = t.b - stats.b, out = new ImageData(cur.width, cur.height), n = cur.width * cur.height;
    for (let k = 0; k < n; k++) {
      const i = k * 4, w = mask[k] > 0 ? Math.min(1, mask[k]) : 0;
      if (w === 0) { out.data.set(cur.data.subarray(i, i + 4), i); continue; }
      const o = rgbToOklab(lut[cur.data[i]], lut[cur.data[i + 1]], lut[cur.data[i + 2]]);
      let a = o[1] + da * w, b = o[2] + db * w;
      if (!inGamut(o[0], a, b)) { const h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, c = maxGamutChroma(o[0], h, Math.hypot(a, b)); a = c * Math.cos((h * Math.PI) / 180); b = c * Math.sin((h * Math.PI) / 180); }
      const [r, g, bl] = linRgb(o[0], a, b); out.data[i] = enc(r); out.data[i + 1] = enc(g); out.data[i + 2] = enc(bl); out.data[i + 3] = 255;
    }
    cur = out; stats = garmentStats(cur, mask) ?? stats;
  }
  return { image: cur, applied: true, skipped: null, chromaIQR: s0.chromaIQR, deltaBefore: before, deltaAfter: deltaEOk(stats, t) };
}
