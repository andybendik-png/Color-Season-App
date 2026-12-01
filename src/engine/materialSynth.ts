import type { SubSeasonId } from '../data/types';
import { describeHex } from './colourConversion';
import type { Oklch } from './oklchSeasons';
import { enc, linRgb, lut, maxGamutChroma, rgbToOklab, trimmedMedian, type StrictRender } from './strictRecolour';

/**
 * Optical Material & Fabric Finish Engine.
 *
 * Architecture: CPU typed-array pipeline (Canvas 2D ImageData in, ImageData out), split in two stages so a 30-swatch grid is cheap:
 *   FIELD  (once per photo/garment/material): guided-filter frequency split → pseudo-normals → GGX specular + Fresnel rim → highlight knee
 *                                             → fold-warped procedural weave → heather fibres. Result: per-pixel L offsets + chroma pulls.
 *   RENDER (once per swatch): L = targetL + shape + texture, gamut-safe chroma, then a float median lock so the garment's trimmed-median
 *                             OKLab lands on the swatch, then sRGB encode. No sorting, no per-pixel cube roots.
 * WebGL2 was not chosen: the field needs masked box filters and quantile statistics (awkward in a fragment shader), the median lock needs a
 * global reduction, and readback would be needed for the median/ΔE checks and PNG export anyway. The field is computed once, so the CPU cost is amortised.
 */

export type WeaveProfile = 'smooth-satin' | 'crisp-poplin' | 'heathered-jersey' | 'brushed-matte' | 'slub-linen' | 'tweed-twill' | 'fine-merino';

export interface MaterialSpec {
  weaveProfile: WeaveProfile;
  label: string;
  /** short name for badges, e.g. "Heathered Matte" */
  shortLabel: string;
  /** GGX roughness, 0.05 (mirror-like) … 0.95 (fully matte) */
  specularRoughness: number;
  /** peak specular lift as a fraction of L, 0 … 0.35 */
  specularAmplitude: number;
  /** how strongly fold edges (grazing normals) are lifted/softened */
  fresnelRimSoftness: number;
  heatherMix: { enabled: boolean; fiberChromaDelta: number; fiberLightnessDelta: number; scalePx: number };
  /** 0 … 1.2: weight of the procedural weave relief and of the original photo's micro detail kept */
  microContrastGain: number;
  /** <1 soft-compresses the top 15 % of the luminance, >1 expands it (more skewed, glossier histogram) */
  highlightKnee: number;
}

const BASE: Record<WeaveProfile, MaterialSpec> = {
  'smooth-satin': { weaveProfile: 'smooth-satin', label: 'Silk Sheen', shortLabel: 'Satin Sheen', specularRoughness: 0.18, specularAmplitude: 0.30, fresnelRimSoftness: 0.15, heatherMix: { enabled: false, fiberChromaDelta: 0, fiberLightnessDelta: 0, scalePx: 0 }, microContrastGain: 0.25, highlightKnee: 1.35 },
  'crisp-poplin': { weaveProfile: 'crisp-poplin', label: 'Crisp Poplin', shortLabel: 'Crisp Poplin', specularRoughness: 0.35, specularAmplitude: 0.16, fresnelRimSoftness: 0.30, heatherMix: { enabled: false, fiberChromaDelta: 0, fiberLightnessDelta: 0, scalePx: 0 }, microContrastGain: 0.5, highlightKnee: 1.15 },
  'fine-merino': { weaveProfile: 'fine-merino', label: 'Fine Merino', shortLabel: 'Fine Merino', specularRoughness: 0.75, specularAmplitude: 0.06, fresnelRimSoftness: 0.6, heatherMix: { enabled: false, fiberChromaDelta: 0, fiberLightnessDelta: 0, scalePx: 0 }, microContrastGain: 0.55, highlightKnee: 0.85 },
  'heathered-jersey': { weaveProfile: 'heathered-jersey', label: 'Heathered Cotton', shortLabel: 'Heathered Matte', specularRoughness: 0.86, specularAmplitude: 0.02, fresnelRimSoftness: 0.7, heatherMix: { enabled: true, fiberChromaDelta: 0.014, fiberLightnessDelta: 0.035, scalePx: 2.4 }, microContrastGain: 0.8, highlightKnee: 0.6 },
  'brushed-matte': { weaveProfile: 'brushed-matte', label: 'Brushed Matte', shortLabel: 'Brushed Matte', specularRoughness: 0.9, specularAmplitude: 0.01, fresnelRimSoftness: 0.9, heatherMix: { enabled: false, fiberChromaDelta: 0, fiberLightnessDelta: 0, scalePx: 0 }, microContrastGain: 0.45, highlightKnee: 0.55 },
  'slub-linen': { weaveProfile: 'slub-linen', label: 'Slub Linen', shortLabel: 'Slub Linen', specularRoughness: 0.88, specularAmplitude: 0.03, fresnelRimSoftness: 0.6, heatherMix: { enabled: false, fiberChromaDelta: 0, fiberLightnessDelta: 0, scalePx: 0 }, microContrastGain: 1.0, highlightKnee: 0.75 },
  'tweed-twill': { weaveProfile: 'tweed-twill', label: 'Tweed / Twill', shortLabel: 'Tweed Twill', specularRoughness: 0.85, specularAmplitude: 0.02, fresnelRimSoftness: 0.5, heatherMix: { enabled: false, fiberChromaDelta: 0, fiberLightnessDelta: 0, scalePx: 0 }, microContrastGain: 1.1, highlightKnee: 0.7 },
};
export const WEAVE_PROFILES = Object.keys(BASE) as WeaveProfile[];

type Over = Partial<Omit<MaterialSpec, 'weaveProfile'>>;
interface Variant { profile: WeaveProfile; note: string; over?: Over }
export interface SeasonMaterialPlan { primary: Variant; secondary: Variant[]; /** allowed GGX roughness band for this season */ roughnessBand: [number, number] }

const polished: Variant = { profile: 'fine-merino', note: 'polished fine merino', over: { label: 'Polished Merino', shortLabel: 'Polished Merino', specularRoughness: 0.40, specularAmplitude: 0.14, highlightKnee: 1.2, fresnelRimSoftness: 0.25 } };

/** Primary + 2–3 secondary finishes for each of the 12 seasons. Rationale: softer / warmer / deeper seasons read best in matte, textured cloth (low specular, no hard highlights); crisp, cool, bright seasons in clean, smooth, more reflective cloth. */
export const SEASON_MATERIALS: Record<SubSeasonId, SeasonMaterialPlan> = {
  'soft-summer': { roughnessBand: [0.80, 0.92], primary: { profile: 'heathered-jersey', note: 'cool-grey heathered jersey, zero sharp sheen' },
    secondary: [{ profile: 'brushed-matte', note: 'brushed matte' }, { profile: 'fine-merino', note: 'fine merino', over: { specularRoughness: 0.82, specularAmplitude: 0.03 } }, { profile: 'crisp-poplin', note: 'washed matte poplin', over: { label: 'Washed Poplin', shortLabel: 'Washed Poplin', specularRoughness: 0.88, specularAmplitude: 0.02, highlightKnee: 0.65 } }] },
  'soft-autumn': { roughnessBand: [0.82, 0.95], primary: { profile: 'brushed-matte', note: 'brushed matte' },
    secondary: [{ profile: 'slub-linen', note: 'slub linen' }, { profile: 'heathered-jersey', note: 'heathered jersey' }] },
  'light-summer': { roughnessBand: [0.55, 0.80], primary: { profile: 'fine-merino', note: 'airy soft-lustre merino', over: { specularRoughness: 0.62, specularAmplitude: 0.08, microContrastGain: 0.35, highlightKnee: 0.95 } },
    secondary: [{ profile: 'crisp-poplin', note: 'soft matte poplin', over: { specularRoughness: 0.6, specularAmplitude: 0.08, microContrastGain: 0.35, highlightKnee: 0.95 } }, { profile: 'heathered-jersey', note: 'light heathered jersey', over: { specularRoughness: 0.78, microContrastGain: 0.45 } }] },
  'light-spring': { roughnessBand: [0.35, 0.75], primary: { profile: 'crisp-poplin', note: 'airy crisp poplin', over: { specularRoughness: 0.5, specularAmplitude: 0.1, microContrastGain: 0.35, highlightKnee: 1.0 } },
    secondary: [{ profile: 'fine-merino', note: 'light fine merino', over: { specularRoughness: 0.6, microContrastGain: 0.35 } }, { profile: 'smooth-satin', note: 'soft-lustre satin', over: { specularRoughness: 0.4, specularAmplitude: 0.14, highlightKnee: 1.1, microContrastGain: 0.2 } }] },
  'true-summer': { roughnessBand: [0.68, 0.82], primary: { profile: 'fine-merino', note: 'fine merino', over: { specularRoughness: 0.75 } },
    secondary: [{ profile: 'heathered-jersey', note: 'heathered jersey', over: { specularRoughness: 0.8 } }, { profile: 'crisp-poplin', note: 'matte poplin', over: { specularRoughness: 0.7, specularAmplitude: 0.05, highlightKnee: 0.9 } }] },
  'true-autumn': { roughnessBand: [0.7, 0.95], primary: { profile: 'tweed-twill', note: 'tweed / twill' },
    secondary: [{ profile: 'slub-linen', note: 'slub linen' }, { profile: 'brushed-matte', note: 'brushed matte' }] },
  'deep-autumn': { roughnessBand: [0.7, 0.95], primary: { profile: 'tweed-twill', note: 'tweed / twill', over: { specularRoughness: 0.82 } },
    secondary: [{ profile: 'slub-linen', note: 'slub linen' }, { profile: 'brushed-matte', note: 'brushed matte', over: { specularRoughness: 0.86 } }] },
  'true-winter': { roughnessBand: [0.15, 0.40], primary: { profile: 'crisp-poplin', note: 'crisp poplin' },
    secondary: [{ profile: 'smooth-satin', note: 'smooth satin' }, polished] },
  'deep-winter': { roughnessBand: [0.15, 0.40], primary: { profile: 'smooth-satin', note: 'smooth satin' },
    secondary: [{ profile: 'crisp-poplin', note: 'crisp poplin' }, polished] },
  'bright-winter': { roughnessBand: [0.15, 0.40], primary: { profile: 'smooth-satin', note: 'smooth satin' },
    secondary: [{ profile: 'crisp-poplin', note: 'crisp poplin' }, polished] },
  'true-spring': { roughnessBand: [0.25, 0.60], primary: { profile: 'crisp-poplin', note: 'crisp poplin', over: { specularRoughness: 0.42 } },
    secondary: [{ profile: 'smooth-satin', note: 'smooth satin', over: { specularRoughness: 0.3, specularAmplitude: 0.24 } }, { profile: 'fine-merino', note: 'fine merino', over: { specularRoughness: 0.58, specularAmplitude: 0.09 } }] },
  'bright-spring': { roughnessBand: [0.15, 0.45], primary: { profile: 'smooth-satin', note: 'smooth satin', over: { specularRoughness: 0.24, specularAmplitude: 0.26 } },
    secondary: [{ profile: 'crisp-poplin', note: 'crisp poplin', over: { specularRoughness: 0.35 } }, polished] },
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const specOf = (v: Variant): MaterialSpec => ({ ...BASE[v.profile], ...v.over, heatherMix: { ...BASE[v.profile].heatherMix, ...(v.over?.heatherMix ?? {}) } });

/** UI choice: season-optimal, the untouched photo, or one explicit finish. */
export type FinishChoice = 'auto' | 'original' | WeaveProfile;
export const FINISH_OPTIONS: { value: FinishChoice; label: string }[] = [
  { value: 'auto', label: 'Auto (Season Best)' }, { value: 'original', label: 'Original Fabric' },
  { value: 'heathered-jersey', label: 'Heathered Cotton' }, { value: 'brushed-matte', label: 'Brushed Matte' }, { value: 'crisp-poplin', label: 'Crisp Poplin' },
  { value: 'smooth-satin', label: 'Silk Sheen' }, { value: 'slub-linen', label: 'Slub Linen' }, { value: 'tweed-twill', label: 'Tweed/Twill' }, { value: 'fine-merino', label: 'Fine Merino' },
];

/** The season's primary and secondary finishes as ready-to-use specs (roughness already inside the season band). */
export function seasonMaterials(seasonId: SubSeasonId): { primary: MaterialSpec; secondary: MaterialSpec[]; roughnessBand: [number, number] } {
  const p = SEASON_MATERIALS[seasonId], [lo, hi] = p.roughnessBand;
  const fit = (v: Variant) => { const s = specOf(v); return { ...s, specularRoughness: clamp(s.specularRoughness, lo, hi) }; };
  return { primary: fit(p.primary), secondary: p.secondary.map((v) => { const s = specOf(v); return { ...s, specularRoughness: clamp(s.specularRoughness, 0.05, 0.95) }; }), roughnessBand: p.roughnessBand };
}

/** null = keep the original fabric. 'auto' = the season's primary finish; an explicit finish is used as is. */
export function materialFor(seasonId: SubSeasonId, choice: FinishChoice): MaterialSpec | null {
  if (choice === 'original') return null;
  if (choice === 'auto') return seasonMaterials(seasonId).primary;
  return { ...BASE[choice], heatherMix: { ...BASE[choice].heatherMix } };
}

// ---------------------------------------------------------------------------------------------------------------- noise
const hash = (x: number, y: number, s: number) => {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
};
/** smooth value noise, 0..1 */
const vnoise = (x: number, y: number, s: number) => {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  const top = a + (b - a) * u;
  return top + (c + (d - c) * u - top) * v;
};
const sn = (x: number, y: number, s: number) => (vnoise(x, y, s) - 0.5) * 2; // -1..1
const TAU = Math.PI * 2;
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** Weave relief in about [-1, 1] at yarn coordinates (u, v), where one unit = one yarn period. All functions are continuous: no tiles, so no seams. */
function weave(p: WeaveProfile, u: number, v: number, seed: number): number {
  switch (p) {
    case 'smooth-satin': return 0.55 * sn(u * 0.12, v * 1.5, seed) + 0.25 * Math.sin(TAU * v);
    case 'crisp-poplin': return 0.7 * Math.sin(TAU * u) * Math.sin(TAU * v) + 0.3 * sn(u * 0.5, v * 0.5, seed);
    case 'heathered-jersey': return 0.55 * Math.sin(TAU * u + 1.3 * Math.sin(Math.PI * v)) + 0.3 * Math.sin(TAU * v * 0.5 + 1.7 * u) + 0.25 * sn(u, v, seed);
    case 'brushed-matte': return 0.55 * sn(u * 0.35, v * 0.35, seed) + 0.45 * sn(u * 1.7, v * 1.7, seed + 5);
    case 'slub-linen': return 0.95 * sn(u * 0.14, v * 0.9, seed) + 0.7 * sn(u * 0.9, v * 0.14, seed + 9) + 0.35 * Math.sin(TAU * u) * Math.sin(TAU * v);
    case 'tweed-twill': {
      const dir = clamp(2 * Math.sin((TAU * u) / 14), -1, 1); // smoothly alternating twill direction (herringbone without hard seams)
      const fleck = sn(u * 2.1, v * 2.1, seed + 3), speck = fleck * fleck * fleck;
      return 0.7 * Math.sin(TAU * (u + 0.9 * dir * v) * 0.5) + 0.35 * sn(u * 0.4, v * 0.4, seed) + 0.9 * speck;
    }
    case 'fine-merino': return 0.45 * Math.sin(TAU * u) * Math.cos(TAU * v * 0.5) + 0.4 * sn(u * 1.3, v * 1.3, seed);
  }
}

// ---------------------------------------------------------------------------------------------------------------- filters
/** Window sums (clipped at the borders), separable running sum. */
function boxSum(src: Float32Array, W: number, H: number, r: number, out: Float32Array, tmp: Float32Array) {
  for (let y = 0; y < H; y++) {
    const o = y * W; let s = 0;
    for (let x = 0; x <= Math.min(r, W - 1); x++) s += src[o + x];
    for (let x = 0; x < W; x++) { tmp[o + x] = s; const add = x + r + 1, sub = x - r; if (add < W) s += src[o + add]; if (sub >= 0) s -= src[o + sub]; }
  }
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let y = 0; y <= Math.min(r, H - 1); y++) s += tmp[y * W + x];
    for (let y = 0; y < H; y++) { out[y * W + x] = s; const add = y + r + 1, sub = y - r; if (add < H) s += tmp[add * W + x]; if (sub >= 0) s -= tmp[sub * W + x]; }
  }
}
const sortedCopy = (a: ArrayLike<number>) => Float32Array.from(a as ArrayLike<number>).sort();
const q = (s: Float32Array, p: number) => (s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))] : 0);

// ---------------------------------------------------------------------------------------------------------------- field + render
export interface MaterialPrep { spec: MaterialSpec; apply: (toHex: string) => StrictRender; /** per masked pixel macro/shape and texture offsets, exposed for diagnostics */ stats: { pixels: number; pitchPx: number; microAttenuation: number } }

const ENC = (() => { const t = new Uint8Array(4097); for (let i = 0; i <= 4096; i++) t[i] = enc(i / 4096); return t; })();
const LIGHT = (() => { const l = [-0.4, -0.5, 0.77], n = Math.hypot(l[0], l[1], l[2]); const L = l.map((v) => v / n); const h = [L[0], L[1], L[2] + 1], hn = Math.hypot(h[0], h[1], h[2]); return h.map((v) => v / hn); })();

export function prepareMaterialRecolour(src: ImageData, mask: Float32Array, spec: MaterialSpec, seed = 1): MaterialPrep {
  const W = src.width, H = src.height, N = W * H, d = src.data;
  // masked pixel list (partial mask included so soft edges blend), core = reliably garment
  let n = 0; for (let k = 0; k < N; k++) if (mask[k] > 0.003) n++;
  const idx = new Int32Array(n), wt = new Float32Array(n), core = new Uint8Array(n);
  { let j = 0; for (let k = 0; k < N; k++) if (mask[k] > 0.003) { idx[j] = k; wt[j] = mask[k]; core[j] = mask[k] >= 0.9 ? 1 : 0; j++; } }
  const L = new Float32Array(N), w = new Float32Array(N);
  for (let j = 0; j < n; j++) { const k = idx[j], o = rgbToOklab(lut[d[k * 4]], lut[d[k * 4 + 1]], lut[d[k * 4 + 2]]); L[k] = o[0]; w[k] = 1; }

  // 1) frequency separation: masked guided filter (self-guided, edge preserving) → L_macro; L_micro = L - L_macro
  const r = Math.max(3, Math.round(Math.min(W, H) * 0.03)), eps = 0.0016;
  const tmp = new Float32Array(N), W0 = new Float32Array(N), S1 = new Float32Array(N), S2 = new Float32Array(N), buf = new Float32Array(N);
  boxSum(w, W, H, r, W0, tmp);
  for (let k = 0; k < N; k++) buf[k] = L[k] * w[k]; boxSum(buf, W, H, r, S1, tmp);
  for (let k = 0; k < N; k++) buf[k] = L[k] * L[k] * w[k]; boxSum(buf, W, H, r, S2, tmp);
  const A = new Float32Array(N), B = new Float32Array(N);
  for (let k = 0; k < N; k++) { const c = Math.max(W0[k], 1e-6), m = S1[k] / c, v = Math.max(0, S2[k] / c - m * m), a = v / (v + eps); A[k] = a * w[k]; B[k] = (m - a * m) * w[k]; }
  boxSum(A, W, H, r, S1, tmp); boxSum(B, W, H, r, S2, tmp);
  const macro = new Float32Array(N);
  for (let j = 0; j < n; j++) { const k = idx[j], c = Math.max(W0[k], 1e-6); macro[k] = (S1[k] / c) * L[k] + S2[k] / c; }

  // 2) pseudo-normals from the smoothed macro gradients
  const r2 = 2; for (let k = 0; k < N; k++) buf[k] = macro[k] * w[k]; boxSum(buf, W, H, r2, S1, tmp); boxSum(w, W, H, r2, S2, tmp);
  const sm = new Float32Array(N); for (let j = 0; j < n; j++) { const k = idx[j]; sm[k] = S1[k] / Math.max(S2[k], 1e-6); }
  const gx = new Float32Array(n), gy = new Float32Array(n), mags: number[] = [];
  for (let j = 0; j < n; j++) {
    const k = idx[j], x = k % W, y = (k / W) | 0, c = sm[k];
    const at = (xx: number, yy: number) => { if (xx < 0 || yy < 0 || xx >= W || yy >= H) return c; const kk = yy * W + xx; return w[kk] ? sm[kk] : c; };
    gx[j] = (at(x + 1, y) - at(x - 1, y)) / 2; gy[j] = (at(x, y + 1) - at(x, y - 1)) / 2;
    if (core[j]) mags.push(Math.hypot(gx[j], gy[j]));
  }
  const sMags = sortedCopy(mags), gScale = 0.84 / Math.max(q(sMags, 0.9), 0.01);

  // 3) specular (GGX ratio D/D(1)) + Fresnel rim from the normals; 4) shape field
  const a2 = Math.max(0.0025, spec.specularRoughness * spec.specularRoughness), a22 = a2 * a2;
  const shape = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const nx = -gx[j] * gScale, ny = -gy[j] * gScale, il = 1 / Math.hypot(nx, ny, 1), nz = il;
    const nh = clamp((nx * il) * LIGHT[0] + (ny * il) * LIGHT[1] + nz * LIGHT[2], 0, 1), dd = nh * nh * (a2 - 1) + 1;
    const ggx = a22 / (dd * dd), rim = Math.pow(1 - nz, 2.5);
    shape[j] = macro[idx[j]] + spec.specularAmplitude * 0.6 * ggx + spec.fresnelRimSoftness * 0.25 * rim;
  }
  const coreVals = (arr: Float32Array) => { const o: number[] = []; for (let j = 0; j < n; j++) if (core[j]) o.push(arr[j]); return sortedCopy(o); };
  let sh = coreVals(shape); const m0 = q(sh, 0.5); for (let j = 0; j < n; j++) shape[j] -= m0; sh = coreVals(shape);
  // highlight knee: top 15 % of the shape distribution
  const x85 = q(sh, 0.85);
  for (let j = 0; j < n; j++) if (shape[j] > x85) shape[j] = x85 + (shape[j] - x85) * spec.highlightKnee;
  sh = coreVals(shape); const m1 = q(sh, 0.5); for (let j = 0; j < n; j++) shape[j] -= m1;

  // 5) fold-warped procedural weave + attenuated photo micro detail + heather fibres
  const area = core.reduce((s, c) => s + c, 0), pitch = clamp(Math.sqrt(Math.max(area, 1)) / 55, 2.4, 7);
  const gain = spec.microContrastGain, keep = 0.1 + 0.1 * Math.min(gain, 1); // 80–90 % of the photo's micro contrast is removed
  const tex = new Float32Array(n), hc = new Float32Array(n);
  const hm = spec.heatherMix, hf = Math.max(1, hm.scalePx * pitch / 2.2);
  for (let j = 0; j < n; j++) {
    const k = idx[j], x = k % W, y = (k / W) | 0;
    const wx = gx[j] * gScale * pitch * 2.5, wy = gy[j] * gScale * pitch * 2.5; // fold-aligned UV displacement
    const u = (x + wx) / pitch, v = (y + wy) / pitch;
    let t = keep * clamp(L[k] - macro[k], -0.04, 0.04) + weave(spec.weaveProfile, u, v, seed) * 0.035 * gain;
    if (hm.enabled) {
      const f1 = vnoise(x / hf, y / hf, seed + 7) * 0.65 + vnoise(x / (hf * 0.45), y / (hf * 0.45), seed + 13) * 0.35;
      t += sn(x / (hf * 0.6) + 31, y / (hf * 0.6), seed + 11) * hm.fiberLightnessDelta; // grey yarn: lighter / darker flecks
      hc[j] = smooth(0.4, 0.7, f1) * hm.fiberChromaDelta; // chroma pulled toward neutral grey
    }
    tex[j] = t;
  }
  { const tv = coreVals(tex); const mt = q(tv, 0.5); for (let j = 0; j < n; j++) tex[j] -= mt; }

  // total range, for the contrast shrink
  const tot = new Float32Array(n); for (let j = 0; j < n; j++) tot[j] = shape[j] + tex[j];
  const tq = coreVals(tot), D05 = q(tq, 0.05), D95 = q(tq, 0.95);

  // subsample of core pixels used to verify the median on the real 8-bit output
  const coreIdx: number[] = []; for (let j = 0; j < n; j++) if (core[j]) coreIdx.push(j);
  const stride = Math.max(1, Math.floor(coreIdx.length / 4000)), probe = coreIdx.filter((_, i) => i % stride === 0);

  const LB = 2048, AB = 4096;
  const histMedian = (h: Int32Array, total: number, lo: number, hi: number) => { let acc = 0; const half = total / 2; for (let i = 0; i < h.length; i++) { acc += h[i]; if (acc >= half) return lo + ((i + 0.5) / h.length) * (hi - lo); } return (lo + hi) / 2; };

  return {
    spec, stats: { pixels: n, pitchPx: pitch, microAttenuation: 1 - keep },
    apply(toHex: string): StrictRender {
      const t = describeHex(toHex).oklch, target: Oklch = { L: t.L, C: t.C, h: ((t.h % 360) + 360) % 360 };
      const texScale = 1 - 0.5 * smooth(0.7, 0.92, target.L); // light colours keep the weave quieter so pastels stay clean
      let s = 1;
      if (D95 > 1e-4 && target.L + D95 > 0.995) s = Math.min(s, Math.max(0.15, (0.995 - target.L) / D95));
      if (-D05 > 1e-4 && target.L + D05 < 0.02) s = Math.min(s, Math.max(0.15, (target.L - 0.02) / -D05));
      const hr = (target.h * Math.PI) / 180, ca = Math.cos(hr), sa = Math.sin(hr);
      const cmax = new Float32Array(1026).fill(-1);
      const La = new Float32Array(n), Aa = new Float32Array(n), Ba = new Float32Array(n);
      const hl = new Int32Array(LB), ha = new Int32Array(AB), hb = new Int32Array(AB); let cnt = 0;
      for (let j = 0; j < n; j++) {
        const Lp = clamp(target.L + s * (shape[j] + texScale * tex[j]), 0.01, 0.995), qi = Math.round(Lp * 1024);
        let cm = cmax[qi]; if (cm < 0) { cm = maxGamutChroma(qi / 1024, target.h, target.C); cmax[qi] = cm; }
        const c = Math.max(0, cm - hc[j] * texScale), a = c * ca, b = c * sa;
        La[j] = Lp; Aa[j] = a; Ba[j] = b;
        if (core[j]) { hl[Math.min(LB - 1, Math.max(0, (Lp * LB) | 0))]++; ha[clamp(((a + 0.5) * AB) | 0, 0, AB - 1)]++; hb[clamp(((b + 0.5) * AB) | 0, 0, AB - 1)]++; cnt++; }
      }
      // float median lock: shift so the garment's median OKLab is the swatch's
      let dL = target.L - histMedian(hl, cnt, 0, 1), dA = target.C * ca - histMedian(ha, cnt, -0.5, 0.5), dB = target.C * sa - histMedian(hb, cnt, -0.5, 0.5);
      const out = new ImageData(W, H), o = out.data; o.set(d);
      let median: Oklch = { L: target.L, C: target.C, h: target.h };
      for (let it = 0; it < 3; it++) {
        for (let j = 0; j < n; j++) {
          const k4 = idx[j] * 4, wj = wt[j];
          const Lq = clamp(La[j] + dL, 0.005, 0.998); let a = Aa[j] + dA, b = Ba[j] + dB;
          let [rr, gg, bb] = linRgb(Lq, a, b);
          if (rr < -1e-4 || rr > 1.0001 || gg < -1e-4 || gg > 1.0001 || bb < -1e-4 || bb > 1.0001) {
            let lo = 0, hi = 1; for (let i = 0; i < 7; i++) { const mid = (lo + hi) / 2, c = linRgb(Lq, a * mid, b * mid); if (c[0] >= -1e-4 && c[0] <= 1.0001 && c[1] >= -1e-4 && c[1] <= 1.0001 && c[2] >= -1e-4 && c[2] <= 1.0001) lo = mid; else hi = mid; }
            a *= lo; b *= lo; [rr, gg, bb] = linRgb(Lq, a, b);
          }
          const R = ENC[Math.round(clamp(rr, 0, 1) * 4096)], G = ENC[Math.round(clamp(gg, 0, 1) * 4096)], Bv = ENC[Math.round(clamp(bb, 0, 1) * 4096)];
          if (wj >= 0.999) { o[k4] = R; o[k4 + 1] = G; o[k4 + 2] = Bv; } else { o[k4] = Math.round(d[k4] * (1 - wj) + R * wj); o[k4 + 1] = Math.round(d[k4 + 1] * (1 - wj) + G * wj); o[k4 + 2] = Math.round(d[k4 + 2] * (1 - wj) + Bv * wj); }
        }
        // verify on the 8-bit output
        const Ls: number[] = [], As: number[] = [], Bs: number[] = [];
        for (const j of probe) { const k4 = idx[j] * 4, ox = rgbToOklab(lut[o[k4]], lut[o[k4 + 1]], lut[o[k4 + 2]]); Ls.push(ox[0]); As.push(ox[1]); Bs.push(ox[2]); }
        const mL = trimmedMedian(Ls), mA = trimmedMedian(As), mB = trimmedMedian(Bs);
        median = { L: mL, C: Math.hypot(mA, mB), h: ((Math.atan2(mB, mA) * 180) / Math.PI + 360) % 360 };
        const eL = target.L - mL, eA = target.C * ca - mA, eB = target.C * sa - mB;
        if (Math.hypot(eL, eA, eB) < 0.004 || it === 2) break;
        dL += eL; dA += eA; dB += eB;
      }
      return { image: out, median, target };
    },
  };
}

/** A neutral, softly draped cloth (grey L-only shading) plus an all-ones mask: gives swatch-only grids something for the finish to act on. */
export function syntheticCloth(w: number, h: number): { image: ImageData; mask: Float32Array } {
  const image = new ImageData(w, h), mask = new Float32Array(w * h).fill(1), sc = Math.max(w, h) / 260;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = x / sc, Y = y / sc;
    const Lv = 0.64 + 0.15 * Math.sin(X * 0.045 + 1.3 * Math.sin(Y * 0.021)) + 0.09 * Math.sin(Y * 0.031 + X * 0.012 + 1) + 0.04 * Math.sin((X + Y) * 0.09);
    const v = enc(Lv * Lv * Lv), k = (y * w + x) * 4;
    image.data[k] = v; image.data[k + 1] = v; image.data[k + 2] = v; image.data[k + 3] = 255;
  }
  return { image, mask };
}
