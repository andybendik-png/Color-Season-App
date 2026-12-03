import { segmentLabels } from './segmentation';
import { linearRgbToXyz, srgbToLinear, xyzToLab } from './colourConversion';

const hex2 = (v: number) => Math.round(v).toString(16).padStart(2, '0');
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

export type GarmentPart = 'any' | 'top' | 'bottom';
export interface GarmentReading { hex: string; x: number; y: number }
/** Optional knobs for one measurement. Defaults reproduce the plain reading. */
export interface GarmentOptions {
  part?: GarmentPart;
  /** Which colour cluster wins: the largest (default), the second largest, the darkest or the lightest. */
  cluster?: 'largest' | 'second' | 'darkest' | 'lightest';
  /** 'auto' uses the clothes model when it finds clothes; 'centre' always uses the middle of the picture minus background. */
  area?: 'auto' | 'centre';
  /** Share of the darkest and lightest pixels dropped as shadow/highlight, each side (default 0.1). */
  trim?: number;
}
const asOpts = (o: GarmentPart | GarmentOptions | undefined): GarmentOptions => (typeof o === 'string' ? { part: o } : o ?? {});

/**
 * The garment's colour from RGBA pixel data. Candidate pixels are the clothes mask (segmentation label 4) or, without a
 * mask, the centre of the picture minus background-like pixels. `part` keeps the upper ('top') or lower ('bottom') band
 * of the garment area. The candidates are split into 3 colour clusters and the LARGEST one wins, so a shirt beats a
 * tie, a pocket or a print. Shadow/highlight tails are trimmed, then the per-channel median is taken.
 * x/y is where that colour sits in the picture (0..1) so the photo editor can put its picker there.
 */
export function garmentReading(data: Uint8ClampedArray, w: number, h: number, labels: Uint8Array | null, opt: GarmentPart | GarmentOptions = 'any'): GarmentReading {
  const { part = 'any', cluster = 'largest', area = 'auto', trim = 0.1 } = asOpts(opt);
  let px: number[] = [];
  if (labels && area === 'auto') {
    for (let k = 0; k < w * h; k++) if (labels[k] === 4 && data[k * 4 + 3] > 200) px.push(k * 4);
  }
  if (px.length < w * h * 0.03) {
    px = [];
    const corner = [0, w - 1, (h - 1) * w, h * w - 1].map((k) => k * 4);
    const bg = [0, 1, 2].map((c) => corner.reduce((t, i) => t + data[i + c], 0) / 4);
    const all: number[] = [], kept: number[] = [];
    for (let y = Math.floor(h * 0.15); y < Math.floor(h * 0.85); y++) for (let x = Math.floor(w * 0.2); x < Math.floor(w * 0.8); x++) {
      const i = (y * w + x) * 4; if (data[i + 3] < 200) continue;
      all.push(i);
      if (Math.hypot(data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2]) > 28) kept.push(i);
    }
    px = kept.length >= 20 ? kept : all;
  }
  if (!px.length) return { hex: '#808080', x: 0.5, y: 0.5 };
  const row = (i: number) => Math.floor(i / 4 / w);
  if (part !== 'any') {
    let lo = h, hi = 0;
    for (const i of px) { const y = row(i); if (y < lo) lo = y; if (y > hi) hi = y; }
    const cut = lo + (hi - lo) * (part === 'top' ? 0.6 : 0.4);
    const band = px.filter((i) => (part === 'top' ? row(i) <= cut : row(i) >= cut));
    if (band.length >= 20) px = band;
  }
  // 3-means in RGB, seeded from lightness quantiles.
  const lum = (i: number) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  const sorted = [...px].sort((a, b) => lum(a) - lum(b));
  let cen = [0.15, 0.5, 0.85].map((q) => { const i = sorted[Math.floor((sorted.length - 1) * q)]; return [data[i], data[i + 1], data[i + 2]]; });
  let asg = new Array<number>(px.length).fill(0);
  for (let it = 0; it < 6; it++) {
    const sum = cen.map(() => [0, 0, 0, 0]);
    px.forEach((i, n) => {
      let b = 0, bd = Infinity;
      for (let c = 0; c < cen.length; c++) { const d = (data[i] - cen[c][0]) ** 2 + (data[i + 1] - cen[c][1]) ** 2 + (data[i + 2] - cen[c][2]) ** 2; if (d < bd) { bd = d; b = c; } }
      asg[n] = b; sum[b][0] += data[i]; sum[b][1] += data[i + 1]; sum[b][2] += data[i + 2]; sum[b][3]++;
    });
    cen = cen.map((c, k) => (sum[k][3] ? [sum[k][0] / sum[k][3], sum[k][1] / sum[k][3], sum[k][2] / sum[k][3]] : c));
  }
  // Light and shade of one fabric are one colour: merge clusters with near-identical a*b* and L* within 40
  // (453-garment benchmark: season agreement 62% -> 74%). Black vs white stays two colours.
  const lab = cen.map((c) => xyzToLab(linearRgbToXyz(srgbToLinear([c[0] / 255, c[1] / 255, c[2] / 255]))));
  const root = [0, 1, 2];
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++)
    if (Math.hypot(lab[i].a - lab[j].a, lab[i].b - lab[j].b) < 14 && Math.abs(lab[i].L - lab[j].L) < 40 && cluster === 'largest') root[j] = root[i];
  for (let k = 0; k < 3; k++) root[k] = root[root[k]];
  asg = asg.map((a) => root[a]);
  const size = [0, 0, 0]; asg.forEach((a) => size[a]++);
  const order = [0, 1, 2].filter((k) => size[k] > 0);
  const L = (k: number) => 0.2126 * cen[k][0] + 0.7152 * cen[k][1] + 0.0722 * cen[k][2];
  const bySize = [...order].sort((a, b) => size[b] - size[a]);
  // A cluster smaller than 8% of the candidates is noise (a button, a seam), not a colour choice.
  const real = order.filter((k) => size[k] >= px.length * 0.08);
  const win = cluster === 'second' ? (bySize[1] ?? bySize[0])
    : cluster === 'darkest' ? [...real].sort((a, b) => L(a) - L(b))[0] ?? bySize[0]
    : cluster === 'lightest' ? [...real].sort((a, b) => L(b) - L(a))[0] ?? bySize[0]
    : bySize[0];
  const mine = px.filter((_, n) => asg[n] === win).sort((a, b) => lum(a) - lum(b));
  const t = Math.min(0.4, Math.max(0, trim));
  const lo = Math.floor(mine.length * t), hi = Math.max(lo + 1, Math.ceil(mine.length * (1 - t)));
  const use = mine.slice(lo, hi);
  const hex = '#' + [0, 1, 2].map((c) => hex2(median(use.map((i) => data[i + c])))).join('').toUpperCase();
  // Picker spot: the densest 1/12-size cell of this colour, so it sits inside the garment and not on the tie across its middle.
  const G = 12, cnt = new Array<number>(G * G).fill(0);
  for (const i of mine) cnt[Math.min(G - 1, Math.floor(row(i) * G / h)) * G + Math.min(G - 1, Math.floor(((i / 4) % w) * G / w))]++;
  let bc = 0; cnt.forEach((c, k) => { if (c > cnt[bc]) bc = k; });
  return { hex, x: ((bc % G) + 0.5) / G, y: (Math.floor(bc / G) + 0.5) / G };
}
export const garmentHexFromPixels = (data: Uint8ClampedArray, w: number, h: number, labels: Uint8Array | null, opt: GarmentPart | GarmentOptions = 'any') => garmentReading(data, w, h, labels, opt).hex;

/** Garment colour from an image URL / data URL. Runs the clothes segmentation when the model is available. */
export async function garmentRead(src: string, opt: GarmentPart | GarmentOptions = 'any', maxSide = 384): Promise<GarmentReading> {
  const img = new Image(); img.src = src; await img.decode();
  const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext('2d', { willReadFrequently: true })!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  const labels = asOpts(opt).area === 'centre' ? null : await segmentLabels(c);
  return garmentReading(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, labels, opt);
}
