/**
 * User Reference Twin: 1–4 daylight reference photos (front / left_45 / right_45 / full_body), white-balanced to D65 with gray-world
 * (background-weighted), then skin / hair features for the 12-season contrast scorer.
 */
import type { Oklch } from '../oklchSeasons';
import { hairMedianL, skinMedian, subjectFrom, type SubjectFeatures } from '../faceGarmentRanking';
import { SEG } from './labels';

export type ViewId = 'front' | 'left_45' | 'right_45' | 'full_body';
export const VIEW_IDS: readonly ViewId[] = ['left_45', 'front', 'right_45', 'full_body'];
export const VIEW_LABELS: Record<ViewId, string> = { left_45: 'Left 45°', front: 'Front', right_45: 'Right 45°', full_body: 'Full body' };

const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const enc = (c: number) => { const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(v * 255))); };

export interface WhiteBalance { gains: [number, number, number]; method: 'background' | 'gray-world' | 'none' }
/**
 * Gray-world white balance to a D65 neutral, in linear sRGB (von-Kries style scaling). The reference mean is taken over non-skin,
 * non-hair, un-saturated, un-clipped pixels (the background and clothes) when `labels` is given, so a large face does not drag the cast.
 * Gains are clamped to [0.6, 1.6] and the result keeps the mean luminance of the reference pixels.
 */
export function estimateWhiteBalance(img: ImageData, labels?: Uint8Array | null): WhiteBalance {
  const d = img.data, n = img.width * img.height;
  const acc = [0, 0, 0]; let cnt = 0, bgCnt = 0;
  for (let k = 0; k < n; k++) {
    const c = labels ? labels[k] : -1;
    if (c === SEG.FACE || c === SEG.HAIR || c === SEG.LARM || c === SEG.RARM || c === SEG.LLEG || c === SEG.RLEG) continue;
    const r = d[k * 4], g = d[k * 4 + 1], b = d[k * 4 + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx > 245 || mx < 12 || (mx - mn) / (mx + 1) > 0.5) continue; // clipped, black, or strongly coloured (not a good neutral estimate)
    acc[0] += lin(r); acc[1] += lin(g); acc[2] += lin(b); cnt++; if (c === SEG.BG) bgCnt++;
  }
  if (cnt < 200) return { gains: [1, 1, 1], method: 'none' };
  const m = acc.map((v) => v / cnt), y = (m[0] + m[1] + m[2]) / 3;
  const gains = m.map((v) => Math.min(1.6, Math.max(0.6, y / Math.max(v, 1e-6)))) as [number, number, number];
  return { gains, method: bgCnt > cnt * 0.3 ? 'background' : 'gray-world' };
}
export function applyWhiteBalance(img: ImageData, wb: WhiteBalance): ImageData {
  const out = new ImageData(img.width, img.height), s = img.data, o = out.data;
  const [gr, gg, gb] = wb.gains;
  for (let k = 0; k < s.length; k += 4) { o[k] = enc(lin(s[k]) * gr); o[k + 1] = enc(lin(s[k + 1]) * gg); o[k + 2] = enc(lin(s[k + 2]) * gb); o[k + 3] = s[k + 3]; }
  return out;
}

export interface TwinFeatures { L_skin: number; C_skin: number; h_skin: number; L_hair: number | null; dL_user: number | null }
/** Skin and hair readings from the `face` and `hair` masks of a (white-balanced) photo. */
export function extractTwinFeatures(img: ImageData, labels: Uint8Array): { features: TwinFeatures; subject: SubjectFeatures } | null {
  const sk: [number, number, number][] = [], hr: [number, number, number][] = [], d = img.data;
  for (let k = 0; k < labels.length; k++) {
    const c = labels[k]; if (c !== SEG.FACE && c !== SEG.HAIR) continue;
    (c === SEG.FACE ? sk : hr).push([d[k * 4], d[k * 4 + 1], d[k * 4 + 2]]);
  }
  const skin = skinMedian(sk) as Oklch | null, hairL = hairMedianL(hr);
  const subject = subjectFrom(skin, hairL, 'reference twin (face + hair masks)');
  if (!subject) return null;
  return { subject, features: { L_skin: subject.skin.L, C_skin: subject.skin.C, h_skin: subject.skin.h, L_hair: hairL, dL_user: subject.deltaLUser } };
}

/** Combine per-view readings: the median across views (front/45° views carry the most weight, full_body the least). */
export function mergeTwin(views: Partial<Record<ViewId, TwinFeatures>>): SubjectFeatures | null {
  const w: Record<ViewId, number> = { front: 3, left_45: 2, right_45: 2, full_body: 1 };
  const items = (Object.keys(views) as ViewId[]).map((v) => ({ f: views[v]!, w: w[v] })).filter((x) => Number.isFinite(x.f.L_skin));
  if (!items.length) return null;
  const wmed = (vals: { v: number; w: number }[]) => { const s = [...vals].sort((a, b) => a.v - b.v), tot = s.reduce((a, b) => a + b.w, 0); let acc = 0; for (const x of s) { acc += x.w; if (acc >= tot / 2) return x.v; } return s[s.length - 1].v; };
  const L = wmed(items.map((x) => ({ v: x.f.L_skin, w: x.w }))), C = wmed(items.map((x) => ({ v: x.f.C_skin, w: x.w })));
  // hue: circular mean, weighted
  let sx = 0, sy = 0; for (const x of items) { sx += x.w * Math.cos((x.f.h_skin * Math.PI) / 180); sy += x.w * Math.sin((x.f.h_skin * Math.PI) / 180); }
  const h = ((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360;
  const hairs = items.filter((x) => x.f.L_hair != null).map((x) => ({ v: x.f.L_hair as number, w: x.w }));
  return subjectFrom({ L, C, h }, hairs.length ? wmed(hairs) : null, `reference twin (${items.length} view${items.length > 1 ? 's' : ''})`);
}
