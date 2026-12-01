/**
 * Zero-GPU Garment Gatekeeper: segment (SegFormer labels, else foreground saliency for flat-lays) -> trim top/bottom 5 % luminance ->
 * white-balance -> dominant OKLCH -> strict 12-season gate + personal contrast scorer -> best season-palette match to recolour to.
 */
import { coloursBySeason } from '../../data/database';
import type { SubSeasonId } from '../../data/types';
import { SEASON_SPECS, checkGates, hexToOklch, type Oklch } from '../oklchSeasons';
import { scoreGarment, type GarmentScore, type SubjectFeatures } from '../faceGarmentRanking';
import { enc, estimateCast, linRgb, lut, maxGamutChroma, rgbToOklab, trimmedMedian } from '../strictRecolour';
import { CATEGORY_CLASSES, classMask, maskArea, type TryOnCategory } from './labels';

export const PASS_SCORE = 60;
export interface GateReport {
  score: number; dominant: Oklch; hex: string; pass: boolean; reason: string; breakdown: GarmentScore; violations: string[];
  segmentation: 'segformer' | 'saliency'; pixels: number; ms: number; best: { name: string; hex: string; score: number } | null;
}
const toLch = (L: number, a: number, b: number): Oklch => ({ L, C: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 });
const dEok = (a: [number, number, number], b: [number, number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Flat-lay fallback: foreground = pixels that differ from the median border colour (OKLab ΔE > 0.045), cleaned by a 3×3 open. */
export function saliencyMask(img: ImageData): Uint8Array {
  const { width: w, height: h, data: d } = img, lab = (k: number) => rgbToOklab(lut[d[k * 4]], lut[d[k * 4 + 1]], lut[d[k * 4 + 2]]);
  const b: [number, number, number][] = [], bw = Math.max(2, Math.round(Math.min(w, h) * 0.04));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < bw || y < bw || x >= w - bw || y >= h - bw) b.push(lab(y * w + x));
  const ref: [number, number, number] = [trimmedMedian(b.map((p) => p[0])), trimmedMedian(b.map((p) => p[1])), trimmedMedian(b.map((p) => p[2]))];
  const raw = new Uint8Array(w * h);
  for (let k = 0; k < w * h; k++) if (dEok(lab(k), ref) > 0.045) raw[k] = 1;
  const er = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const k = y * w + x; if (raw[k] && raw[k - 1] && raw[k + 1] && raw[k - w] && raw[k + w]) er[k] = 1; }
  return er;
}

export function measureGarment(img: ImageData, category: TryOnCategory, labels?: Uint8Array | null) {
  const n = img.width * img.height;
  let mask: Uint8Array | null = null, seg: GateReport['segmentation'] = 'saliency';
  if (labels && labels.length === n) { const m = classMask(labels, CATEGORY_CLASSES[category]); if (maskArea(m) >= n * 0.015) { mask = m; seg = 'segformer'; } }
  if (!mask) mask = saliencyMask(img);
  const bgMask = new Float32Array(n); for (let k = 0; k < n; k++) bgMask[k] = mask[k] ? 1 : 0;
  const cast = estimateCast(img.data, bgMask);
  // Sample at most ~24k garment pixels (deterministic stride): the median is stable and the gate stays well under 150 ms at any photo size.
  let total = 0; for (let k = 0; k < n; k++) total += mask[k];
  const stride = Math.max(1, Math.floor(total / 24000)), px: [number, number, number][] = [];
  for (let k = 0, seen = 0; k < n; k++) if (mask[k] && seen++ % stride === 0) px.push(rgbToOklab(lut[img.data[k * 4]], lut[img.data[k * 4 + 1]], lut[img.data[k * 4 + 2]]));
  if (px.length < 30) return null;
  const Ls = px.map((p) => p[0]).sort((a, b) => a - b), lo = Ls[Math.floor(Ls.length * 0.05)], hi = Ls[Math.min(Ls.length - 1, Math.floor(Ls.length * 0.95))];
  const kept = px.filter((p) => p[0] >= lo && p[0] <= hi);
  const L = trimmedMedian(kept.map((p) => p[0]), 0), a = trimmedMedian(kept.map((p) => p[1] - cast.a), 0), b = trimmedMedian(kept.map((p) => p[2] - cast.b), 0);
  return { dominant: toLch(L, a, b), pixels: Math.min(total, kept.length * stride), segmentation: seg, mask };
}

const bestInPalette = (seasonId: SubSeasonId, g: Oklch, subject: SubjectFeatures | null) => {
  const spec = SEASON_SPECS[seasonId];
  let best: { name: string; hex: string; score: number; cost: number } | null = null;
  for (const c of coloursBySeason(seasonId)) {
    const o = hexToOklch(c.hex); if (!checkGates(spec, o).ok) continue;
    const score = scoreGarment(spec, o, subject).total;
    // nearest in OKLab among well-scoring members: keep the garment's identity (hue family) while landing in the season
    const d = dEok([g.L, g.C * Math.cos((g.h * Math.PI) / 180), g.C * Math.sin((g.h * Math.PI) / 180)], [o.L, o.C * Math.cos((o.h * Math.PI) / 180), o.C * Math.sin((o.h * Math.PI) / 180)]);
    const cost = d - score / 400;
    if (!best || cost < best.cost) best = { name: c.name, hex: c.hex, score, cost };
  }
  return best ? { name: best.name, hex: best.hex, score: best.score } : null;
};

export function gateGarment(img: ImageData, category: TryOnCategory, seasonId: SubSeasonId, subject: SubjectFeatures | null, labels?: Uint8Array | null): GateReport | null {
  const t0 = performance.now(), m = measureGarment(img, category, labels);
  if (!m) return null;
  const spec = SEASON_SPECS[seasonId], gate = checkGates(spec, m.dominant), breakdown = scoreGarment(spec, m.dominant, subject);
  const pass = gate.ok && breakdown.total >= PASS_SCORE;
  const reason = pass ? `Inside ${spec.name ?? seasonId} gates${breakdown.note ? ` (${breakdown.note})` : ''}`
    : gate.violations.length ? gate.violations.join('; ') : breakdown.note || `Score ${breakdown.total}% is below ${PASS_SCORE}%`;
  const hex = oklchHex(m.dominant);
  return { score: breakdown.total, dominant: m.dominant, hex, pass, reason, breakdown, violations: gate.violations, segmentation: m.segmentation, pixels: m.pixels, ms: performance.now() - t0, best: bestInPalette(seasonId, m.dominant, subject) };
}

export function oklchHex(o: Oklch): string {
  const c = maxGamutChroma(o.L, o.h, o.C), [r, g, b] = linRgb(o.L, c * Math.cos((o.h * Math.PI) / 180), c * Math.sin((o.h * Math.PI) / 180));
  return `#${[r, g, b].map((v) => enc(v).toString(16).padStart(2, '0')).join('')}`;
}
