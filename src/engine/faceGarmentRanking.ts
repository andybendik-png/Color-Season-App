import type { Oklch, SeasonSpec } from './oklchSeasons';
import { checkGates, chromaCap, hexToOklch } from './oklchSeasons';
import { rgbToOklab, trimmedMedian } from './strictRecolour';

/** Subject colouring measured from the person (medians in OKLCH). */
export interface SubjectFeatures { skin: Oklch; hairL: number | null; /** |L_skin − L_hair|, null when no hair/brow reading */ deltaLUser: number | null; source: string }

const toLch = (L: number, a: number, b: number): Oklch => ({ L, C: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 });
const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

/** Robust skin median from raw RGB triplets: drops specular highlights, deep shadows and lip/blemish-red outliers. */
export function skinMedian(rgb: [number, number, number][]): Oklch | null {
  if (rgb.length < 20) return null;
  let px = rgb.map(([r, g, b]) => rgbToOklab(lin(r), lin(g), lin(b)));
  const Ls = px.map((p) => p[0]).sort((a, b) => a - b), lo = Ls[Math.floor(Ls.length * 0.1)], hi = Ls[Math.floor(Ls.length * 0.93)];
  px = px.filter((p) => p[0] >= lo && p[0] <= hi);           // deep shadow / specular
  const Cm = trimmedMedian(px.map((p) => Math.hypot(p[1], p[2])));
  px = px.filter((p) => Math.hypot(p[1], p[2]) <= Cm * 1.6 + 0.01); // lips / eyes / blush outliers
  if (px.length < 10) return null;
  return toLch(trimmedMedian(px.map((p) => p[0])), trimmedMedian(px.map((p) => p[1])), trimmedMedian(px.map((p) => p[2])));
}
export function hairMedianL(rgb: [number, number, number][]): number | null {
  if (rgb.length < 20) return null;
  const Ls = rgb.map(([r, g, b]) => rgbToOklab(lin(r), lin(g), lin(b))[0]).sort((a, b) => a - b);
  const keep = Ls.slice(0, Math.max(10, Math.floor(Ls.length * 0.9))); // drop sheen highlights
  return trimmedMedian(keep);
}
export function subjectFrom(skin: Oklch | null, hairL: number | null, source: string): SubjectFeatures | null {
  if (!skin) return null;
  return { skin, hairL, deltaLUser: hairL == null ? null : Math.abs(skin.L - hairL), source };
}

/** Read skin and hair/brow pixels of a saved person at their sample points. */
export function subjectFromPoints(img: CanvasImageSource & { width?: number; height?: number }, naturalW: number, naturalH: number,
  points: Record<string, { x: number; y: number; r: number }>): SubjectFeatures | null {
  const cv = document.createElement('canvas'); cv.width = naturalW; cv.height = naturalH;
  const ctx = cv.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!; ctx.drawImage(img, 0, 0, naturalW, naturalH);
  const grab = (keys: string[]) => {
    const out: [number, number, number][] = [];
    for (const k of keys) { const p = points[k]; if (!p) continue; const r = Math.max(3, Math.round(p.r)), x0 = Math.max(0, Math.round(p.x - r)), y0 = Math.max(0, Math.round(p.y - r)), w = Math.min(naturalW - x0, 2 * r), h = Math.min(naturalH - y0, 2 * r);
      if (w < 2 || h < 2) continue; const d = ctx.getImageData(x0, y0, w, h).data;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - w / 2, y - h / 2) <= r) { const i = (y * w + x) * 4; out.push([d[i], d[i + 1], d[i + 2]]); } }
    return out;
  };
  const skin = skinMedian(grab(['cheekL', 'cheekR', 'forehead']));
  let hairL = hairMedianL(grab(['hairTop', 'hairSide']));
  let src = 'saved photo (skin + hair)';
  if (hairL == null) { hairL = hairMedianL(grab(['browL', 'browR'])); src = hairL == null ? 'saved photo (skin only)' : 'saved photo (skin + brows)'; }
  return subjectFrom(skin, hairL, src);
}

/** Subject from a segmentation label map (MediaPipe selfie multiclass: 1 hair, 3 skin). */
export function subjectFromLabels(data: ImageData, labels: Uint8Array): SubjectFeatures | null {
  const sk: [number, number, number][] = [], hr: [number, number, number][] = [];
  for (let k = 0; k < labels.length; k++) { const t = labels[k]; if (t !== 3 && t !== 1) continue; const i = k * 4; (t === 3 ? sk : hr).push([data.data[i], data.data[i + 1], data.data[i + 2]]); }
  return subjectFrom(skinMedian(sk), hairMedianL(hr), 'photo segmentation');
}

export interface GarmentScore { total: number; purity: number; contrast: number; chroma: number; note: string }
const gauss = (x: number, s: number) => Math.exp(-0.5 * (x / s) ** 2);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** Composite 0–100: Season Purity 40 % + Personal Contrast Harmony 35 % + Chroma & Undertone Balance 25 %. */
export function scoreGarment(spec: SeasonSpec, g: Oklch, subject: SubjectFeatures | null): GarmentScore {
  const gate = checkGates(spec, g);
  const purity = gate.ok ? 70 + 30 * clamp(gate.margin * 1.5, 0, 1) : Math.max(0, 35 - 10 * gate.violations.length);
  const [lo, hi] = spec.targetContrastRange, mid = (lo + hi) / 2;
  let contrast: number, note = '';
  if (subject) {
    // the person's own contrast only fine-tunes inside the season's band, never overrides it
    const dUser = subject.deltaLUser, dOpt = dUser == null ? mid : clamp(dUser * 0.65, lo, hi);
    const dG = Math.abs(g.L - subject.skin.L);
    // full marks anywhere inside the season's contrast band (so its staples are never buried); the person's own contrast picks the best spot within it
    const outside = dG < lo ? lo - dG : dG > hi ? dG - hi : 0;
    contrast = 100 * (0.6 * gauss(outside, 0.09) + 0.4 * gauss(dG - dOpt, 0.13));
    if (dG > hi + 0.1) { contrast *= 0.8; note = 'high-contrast spike'; }
    if (dG < 0.06) { contrast *= 0.6; note = 'close to skin lightness (washed out)'; }
  } else { const [lMin, lMax] = spec.lightnessBounds; contrast = 100 * gauss(g.L - (lMin + lMax) / 2, (lMax - lMin) / 2.2); note = 'no face data'; }
  if (spec.comfortL) { // gentle pull toward the season's sweet-spot lightness
    const [cl, ch] = spec.comfortL, out = g.L < cl ? (cl - g.L) / 0.07 : g.L > ch ? (g.L - ch) / 0.12 : 0;
    contrast *= 1 - 0.25 * clamp(out, 0, 1);
  }
  const cap = Math.max(0.03, chromaCap(spec, g.L));
  const intensity = subject?.deltaLUser == null ? 0.5 : clamp(subject.deltaLUser / 0.6, 0, 1);
  const cOpt = cap * (0.4 + 0.45 * intensity);
  const chroma = Math.max(35, 100 * gauss(g.C - cOpt, 0.55 * cap + 0.02));
  const total = Math.round(0.4 * purity + 0.35 * contrast + 0.25 * chroma);
  return { total, purity: Math.round(purity), contrast: Math.round(contrast), chroma: Math.round(chroma), note };
}
export const scoreHex = (spec: SeasonSpec, hex: string, subject: SubjectFeatures | null) => scoreGarment(spec, hexToOklch(hex), subject);

export type SortMode = 'match' | 'light' | 'hue';
export function sortGarments<T extends { hex: string }>(items: T[], mode: SortMode, spec: SeasonSpec, subject: SubjectFeatures | null): T[] {
  const k = items.map((it) => ({ it, o: hexToOklch(it.hex), s: scoreHex(spec, it.hex, subject).total }));
  if (mode === 'match') k.sort((a, b) => b.s - a.s);
  else if (mode === 'light') k.sort((a, b) => b.o.L - a.o.L);
  else k.sort((a, b) => (a.o.C < 0.02 ? -1 : 0) - (b.o.C < 0.02 ? -1 : 0) || a.o.h - b.o.h);
  return k.map((x) => x.it);
}
