/**
 * Picked-garment season estimate (the garment under the circle, over the visible/zoomed area).
 *
 * The single-circle reading collapses a region to ONE colour, so a half/half shirt flips season as the circle
 * moves. Here the garment's pixels are clustered into a few colours, each cluster is classified with the normal
 * `analyseColour`, and the per-cluster season rankings are blended (softmax, weighted by pixel share) into a
 * season distribution. Moving the circle only changes the estimate when it changes which garment is picked.
 *
 * Lighting: a gentle automatic white-balance (gray-world on non-garment, non-saturated pixels, damped and clamped)
 * is applied unless the user has their own correction profile, which then wins. Nothing to set by hand.
 */
import { describeSrgb, linearToSrgb, srgbToHex, srgbToLinear, type Vec3 } from './colourConversion';
import { applyCorrection, isIdentity, type CorrectionSettings } from './colourCorrection';
import { analyseColour } from './seasonalMatching';
import { SEASONS, PRIMARY_SEASON } from '../data/seasons';
import type { SubSeasonId } from '../data/types';

export const OUTFIT_CONFIG = {
  maxPixels: 3000,       // pixels sampled for clustering
  k: 4,                  // max colour clusters
  mergeDE: 6,            // clusters closer than this (CIE76) are one colour
  shadeAB: 14,           // clusters this close in a*b* and within shadeL in L* are one colour in light and shade
  shadeL: 40,            //   (453-garment benchmark: season agreement 65% -> 76%; black vs white stays two colours)
  minShare: 0.05,        // clusters below this share are noise (button, seam)
  trim: 0.04,            // share of darkest / brightest pixels dropped (deep shadow, specular)
  temperature: 3.5,      // softmax temperature in ranking-distance units
  garmentMinArea: 0.02,  // the picked garment must cover this much of the (visible) frame to be trusted
  wbDamp: 0.6,           // fraction of the estimated cast that is corrected
  wbClamp: [0.85, 1.18] as [number, number],
  wbMinPixels: 200,
  smoothFrames: 5,
};

export interface Circle { cx: number; cy: number; r: number }
export interface OutfitCluster { hex: string; share: number; top: SubSeasonId; topName: string }
export interface OutfitSeasonShare { id: SubSeasonId; name: string; share: number }
export interface OutfitLighting { applied: 'user' | 'auto' | 'none'; gains: Vec3; uncertain: boolean }
/** The item that was judged, and the other items found in the frame (each judged on its own). */
export interface OutfitGarment { name: string; cropUrl?: string }
export interface OutfitItem { name: string; area: number; top: SubSeasonId; topName: string; share: number; hex: string; picked: boolean }
export interface OutfitSeason {
  region: 'garment' | 'circle';
  garment?: OutfitGarment;       // set when a garment parser identified the picked item
  items?: OutfitItem[];          // every item found in the visible frame, largest first
  shares: Record<SubSeasonId, number>;
  seasons: OutfitSeasonShare[];  // sorted, descending
  top: OutfitSeasonShare;
  margin: number;                // top share minus second share
  confidence: 'Clear' | 'Leaning' | 'Mixed';
  clusters: OutfitCluster[];
  lighting: OutfitLighting;
  circleTop: SubSeasonId | null; // what the circle's own colour says, for the "this spot vs outfit" note
}
export interface OutfitOptions {
  /** User's calibration. Non-identity wins over the automatic fix. */
  correction?: CorrectionSettings | null;
  /** Disable the automatic lighting fix (e.g. the user chose "raw"). */
  auto?: boolean;
  /** Lighting gains measured on a wider frame (e.g. the whole photo while the view is zoomed in). */
  gains?: { gains: Vec3; uncertain: boolean };
}

const lumaOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Automatic lighting fix: damped per-channel linear gains from gray-world on neutral-ish non-garment pixels. */
export function autoLightingGains(data: Uint8ClampedArray, w: number, h: number, labels: Uint8Array | null): { gains: Vec3; uncertain: boolean } {
  const C = OUTFIT_CONFIG;
  const sum: Vec3 = [0, 0, 0];
  let n = 0;
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 12000)));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const k = y * w + x, i = k * 4;
    if (data[i + 3] < 200) continue;
    if (labels && (labels[k] === 4 || labels[k] === 2 || labels[k] === 3 || labels[k] === 1)) continue; // garment, skin, hair
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = lumaOf(r, g, b);
    if (l < 0.1 || l > 0.95 || (mx > 0 && (mx - mn) / mx > 0.45)) continue; // dark, clipped, or saturated (a coloured wall is not a light cast)
    const lin = srgbToLinear([r, g, b]);
    sum[0] += lin[0]; sum[1] += lin[1]; sum[2] += lin[2]; n++;
  }
  if (n < C.wbMinPixels) return { gains: [1, 1, 1], uncertain: true };
  const m = sum.map((v) => v / n);
  const gray = (m[0] + m[1] + m[2]) / 3;
  let g = m.map((v) => Math.pow(gray / Math.max(v, 1e-4), C.wbDamp));
  let uncertain = false;
  g = g.map((v) => { const c = Math.min(C.wbClamp[1], Math.max(C.wbClamp[0], v)); if (c !== v) uncertain = true; return c; });
  const lum = lumaOf(g[0], g[1], g[2]); // keep lightness: only the colour cast is corrected
  g = g.map((v) => v / lum);
  if (Math.max(...g.map((v) => Math.abs(v - 1))) < 0.02) return { gains: [1, 1, 1], uncertain };
  return { gains: g as Vec3, uncertain };
}

interface Px { r: number; g: number; b: number; L: number; a: number; bb: number }

function gatherPixels(data: Uint8ClampedArray, w: number, h: number, labels: Uint8Array | null, circle: Circle): { px: Px[]; region: 'garment' | 'circle' } {
  const C = OUTFIT_CONFIG;
  let idx: number[] = [];
  let region: 'garment' | 'circle' = 'circle';
  if (labels) {
    // The picked garment = the connected clothes region the circle sits on (a shirt with a T-shirt showing under it is
    // one region, so the larger area dominates; trousers or a separate jacket are other regions and are left out).
    const seeds: number[] = [];
    const r2 = circle.r * circle.r;
    for (let y = Math.max(0, Math.floor(circle.cy - circle.r)); y <= Math.min(h - 1, Math.ceil(circle.cy + circle.r)); y++)
      for (let x = Math.max(0, Math.floor(circle.cx - circle.r)); x <= Math.min(w - 1, Math.ceil(circle.cx + circle.r)); x++)
        if ((x - circle.cx) ** 2 + (y - circle.cy) ** 2 <= r2 && labels[y * w + x] === 4 && data[(y * w + x) * 4 + 3] > 200) seeds.push(y * w + x);
    const circleArea = Math.PI * r2;
    if (seeds.length >= Math.max(3, circleArea * 0.25)) {
      const seen = new Uint8Array(w * h), q = seeds;
      for (const k of seeds) seen[k] = 1;
      const comp: number[] = [];
      for (let qi = 0; qi < q.length; qi++) {
        const k = q[qi]; comp.push(k);
        const x = k % w, y = (k - x) / w;
        for (const n of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1]) {
          if (n >= 0 && !seen[n] && labels[n] === 4 && data[n * 4 + 3] > 200) { seen[n] = 1; q.push(n); }
        }
      }
      if (comp.length >= w * h * C.garmentMinArea) { idx = comp; region = 'garment'; }
    }
  }
  if (region === 'circle') {
    const r2 = circle.r * circle.r;
    const x0 = Math.max(0, Math.floor(circle.cx - circle.r)), x1 = Math.min(w - 1, Math.ceil(circle.cx + circle.r));
    const y0 = Math.max(0, Math.floor(circle.cy - circle.r)), y1 = Math.min(h - 1, Math.ceil(circle.cy + circle.r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if ((x - circle.cx) ** 2 + (y - circle.cy) ** 2 <= r2 && data[(y * w + x) * 4 + 3] > 200) idx.push(y * w + x);
    }
  }
  const stride = Math.max(1, Math.ceil(idx.length / C.maxPixels));
  const px: Px[] = [];
  for (let n = 0; n < idx.length; n += stride) {
    const i = idx[n] * 4;
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const lab = describeSrgb([r, g, b]).lab;
    px.push({ r, g, b, L: lab.L, a: lab.a, bb: lab.b });
  }
  return { px, region };
}

const d76 = (p: { L: number; a: number; bb: number }, c: number[]) => Math.hypot(p.L - c[0], p.a - c[1], p.bb - c[2]);
const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Deterministic k-means in Lab (farthest-point seeding), merge near-duplicates, drop noise clusters. */
function clusterPixels(all: Px[]): { members: Px[]; share: number }[] {
  const C = OUTFIT_CONFIG;
  if (all.length < 8) return all.length ? [{ members: all, share: 1 }] : [];
  const sorted = [...all].sort((a, b) => a.L - b.L);
  const lo = Math.floor(sorted.length * C.trim), hi = Math.ceil(sorted.length * (1 - C.trim));
  const px = sorted.slice(lo, Math.max(lo + 1, hi));
  const medC = [med(px.map((p) => p.L)), med(px.map((p) => p.a)), med(px.map((p) => p.bb))];
  let seed = px.reduce((best, p) => (d76(p, medC) < d76(best, medC) ? p : best), px[0]);
  const cen: number[][] = [[seed.L, seed.a, seed.bb]];
  while (cen.length < C.k) {
    let far = px[0], fd = -1;
    for (const p of px) { const d = Math.min(...cen.map((c) => d76(p, c))); if (d > fd) { fd = d; far = p; } }
    if (fd < C.mergeDE) break;
    cen.push([far.L, far.a, far.bb]);
  }
  const asg = new Array<number>(px.length).fill(0);
  for (let it = 0; it < 10; it++) {
    const acc = cen.map(() => [0, 0, 0, 0]);
    px.forEach((p, n) => {
      let b = 0, bd = Infinity;
      for (let c = 0; c < cen.length; c++) { const d = d76(p, cen[c]); if (d < bd) { bd = d; b = c; } }
      asg[n] = b; acc[b][0] += p.L; acc[b][1] += p.a; acc[b][2] += p.bb; acc[b][3]++;
    });
    for (let c = 0; c < cen.length; c++) if (acc[c][3]) cen[c] = [acc[c][0] / acc[c][3], acc[c][1] / acc[c][3], acc[c][2] / acc[c][3]];
  }
  // merge clusters whose centres are within mergeDE (union-find on the assignment)
  const parent = cen.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < cen.length; i++) for (let j = i + 1; j < cen.length; j++) {
    if (Math.hypot(cen[i][0] - cen[j][0], cen[i][1] - cen[j][1], cen[i][2] - cen[j][2]) < C.mergeDE || (Math.hypot(cen[i][1] - cen[j][1], cen[i][2] - cen[j][2]) < C.shadeAB && Math.abs(cen[i][0] - cen[j][0]) < C.shadeL)) parent[find(j)] = find(i);
  }
  const groups = new Map<number, Px[]>();
  px.forEach((p, n) => { const g = find(asg[n]); (groups.get(g) ?? groups.set(g, []).get(g)!).push(p); });
  let out = [...groups.values()].map((members) => ({ members, share: members.length / px.length }));
  const kept = out.filter((g) => g.share >= C.minShare);
  out = kept.length ? kept : [out.sort((a, b) => b.share - a.share)[0]];
  const tot = out.reduce((t, g) => t + g.share, 0);
  return out.map((g) => ({ ...g, share: g.share / tot })).sort((a, b) => b.share - a.share);
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function finalise(shares: Record<SubSeasonId, number>, rest: Omit<OutfitSeason, 'shares' | 'seasons' | 'top' | 'margin' | 'confidence'>): OutfitSeason {
  const seasons = SEASONS.map((s) => ({ id: s.id, name: s.name, share: shares[s.id] ?? 0 })).sort((a, b) => b.share - a.share || a.id.localeCompare(b.id));
  const margin = seasons[0].share - seasons[1].share;
  const confidence = seasons[0].share >= 0.5 && margin >= 0.2 ? 'Clear' : margin >= 0.08 ? 'Leaning' : 'Mixed';
  return { ...rest, shares, seasons, top: seasons[0], margin, confidence };
}

export function outfitSeason(data: Uint8ClampedArray, w: number, h: number, labels: Uint8Array | null, circle: Circle, opt: OutfitOptions = {}): OutfitSeason | null {
  const C = OUTFIT_CONFIG;
  const { px, region } = gatherPixels(data, w, h, labels, circle);
  const groups = clusterPixels(px);
  if (!groups.length) return null;

  // Lighting: user's profile wins; otherwise automatic fix (unless disabled).
  const user = opt.correction && !isIdentity(opt.correction) ? opt.correction : null;
  const auto = !user && opt.auto !== false ? (opt.gains ?? autoLightingGains(data, w, h, labels)) : null;
  const lighting: OutfitLighting = user ? { applied: 'user', gains: [1, 1, 1], uncertain: false }
    : auto && (auto.gains[0] !== 1 || auto.gains[1] !== 1 || auto.gains[2] !== 1) ? { applied: 'auto', gains: auto.gains, uncertain: auto.uncertain }
    : { applied: 'none', gains: [1, 1, 1], uncertain: auto?.uncertain ?? false };
  const fix = (s: Vec3): Vec3 => {
    if (user) return applyCorrection(s, user).srgb;
    if (lighting.applied === 'auto') { const l = srgbToLinear(s); return linearToSrgb([l[0] * lighting.gains[0], l[1] * lighting.gains[1], l[2] * lighting.gains[2]].map(clamp01) as Vec3); }
    return s;
  };

  const shares = Object.fromEntries(SEASONS.map((s) => [s.id, 0])) as Record<SubSeasonId, number>;
  const clusters: OutfitCluster[] = [];
  for (const g of groups) {
    const srgb = fix([med(g.members.map((p) => p.r)), med(g.members.map((p) => p.g)), med(g.members.map((p) => p.b))]);
    const an = analyseColour(describeSrgb(srgb));
    const rmin = an.ranking[0].rankingDistance;
    const wts = an.ranking.map((r) => Math.exp(-(r.rankingDistance - rmin) / C.temperature));
    const z = wts.reduce((t, v) => t + v, 0);
    an.ranking.forEach((r, i) => { shares[r.season.id] += g.share * (wts[i] / z); });
    clusters.push({ hex: srgbToHex(srgb), share: g.share, top: an.best.season.id, topName: an.best.season.name });
  }

  // What the circle's own colour says (same lighting fix), to flag "this spot differs from the outfit".
  let circleTop: SubSeasonId | null = null;
  const cpx = circlePixels(data, w, h, circle);
  if (cpx.length) circleTop = analyseColour(describeSrgb(fix([med(cpx.map((p) => p[0])), med(cpx.map((p) => p[1])), med(cpx.map((p) => p[2]))]))).best.season.id;

  return finalise(shares, { region, clusters, lighting, circleTop });
}

function circlePixels(data: Uint8ClampedArray, w: number, h: number, c: Circle): Vec3[] {
  const out: Vec3[] = [], r2 = c.r * c.r;
  const x0 = Math.max(0, Math.floor(c.cx - c.r)), x1 = Math.min(w - 1, Math.ceil(c.cx + c.r));
  const y0 = Math.max(0, Math.floor(c.cy - c.r)), y1 = Math.min(h - 1, Math.ceil(c.cy + c.r));
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0 + 1) * (y1 - y0 + 1)) / 1500)));
  for (let y = y0; y <= y1; y += step) for (let x = x0; x <= x1; x += step) {
    if ((x - c.cx) ** 2 + (y - c.cy) ** 2 > r2) continue;
    const i = (y * w + x) * 4; if (data[i + 3] < 200) continue;
    out.push([data[i] / 255, data[i + 1] / 255, data[i + 2] / 255]);
  }
  return out;
}

/** Average the last few estimates (live camera) so the readout does not flicker. */
export function blendOutfits(list: OutfitSeason[]): OutfitSeason | null {
  if (!list.length) return null;
  const last = list[list.length - 1];
  const shares = Object.fromEntries(SEASONS.map((s) => [s.id, list.reduce((t, o) => t + o.shares[s.id], 0) / list.length])) as Record<SubSeasonId, number>;
  return finalise(shares, { region: last.region, garment: last.garment, items: last.items, clusters: last.clusters, lighting: last.lighting, circleTop: last.circleTop });
}

/** Share of the outfit that belongs to one season (default: the app's primary season). */
export const outfitShareOf = (o: OutfitSeason, id: SubSeasonId = PRIMARY_SEASON) => o.shares[id] ?? 0;

/**
 * Stability check: move the circle around (deterministic offsets) and report how often the top season stays the
 * same, and the largest change in the top season's share. Used by tests and for tuning.
 */
export function jitterStability(data: Uint8ClampedArray, w: number, h: number, labels: Uint8Array | null, circle: Circle, n = 24, opt: OutfitOptions = {}) {
  const base = outfitSeason(data, w, h, labels, circle, opt);
  if (!base) return null;
  let same = 0, worst = 0;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, d = circle.r * (0.5 + (i % 3) * 0.4), rs = 0.7 + ((i * 7) % 5) * 0.15;
    const o = outfitSeason(data, w, h, labels, { cx: circle.cx + Math.cos(a) * d, cy: circle.cy + Math.sin(a) * d, r: circle.r * rs }, opt);
    if (!o) continue;
    if (o.top.id === base.top.id) same++;
    worst = Math.max(worst, Math.abs(o.shares[base.top.id] - base.shares[base.top.id]));
  }
  return { agreement: same / n, worstShareChange: worst, base };
}
