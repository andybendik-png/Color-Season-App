/**
 * Physically-grounded lighting: sRGB -> smooth 31-band reflectance (Jakob-Hanika 2019 sigmoid-polynomial LUT, 17^3 over sRGB-encoded values)
 * x real CIE illuminant SPD -> CIE 1931 XYZ -> CAT16 partial adaptation to the D65 display.
 *
 * Honesty notes: 3-channel sRGB has no spectral information, so the reflectance is the smoothest plausible spectrum for each colour. Real metamerism
 * (two fabrics matching under D65 but differing under another light) cannot be detected from sRGB and is NOT claimed here.
 * The upsampled spectrum reproduces D65 colours to ~3e-3 XYZ; the engine therefore renders the DIFFERENCE between the chosen light and D65 and adds it
 * to the original pixel, so D65 -> D65 is an exact identity and the upsampling error cancels to first order for other lights.
 */
import { CMF_XYZ, JH_COEFF_B64, JH_GRID, SPD } from './spectralData';

export const BANDS = 31;
export type IlluminantId = 'D65' | 'A' | 'LED-B3' | 'D50';
export interface LightPreset { id: IlluminantId; label: string; cct: number; note: string }
export const LIGHT_PRESETS: LightPreset[] = [
  { id: 'D65', label: 'Daylight', cct: 6504, note: 'CIE D65 - exact identity baseline' },
  { id: 'A', label: 'Warm Home', cct: 2856, note: 'CIE Illuminant A (tungsten, Planckian 2856 K)' },
  { id: 'LED-B3', label: 'Office & Retail', cct: 4003, note: 'CIE LED-B3 (white LED, ~4000 K)' },
  { id: 'D50', label: 'Golden Hour', cct: 5003, note: 'CIE D50 (~5000 K) - a stand-in for low-sun light, not a measured sunset' },
];
export const DEFAULT_D = 0.75;
export const clampD = (d: number) => Math.min(1, Math.max(0.5, d));

export const M_SRGB = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.0721750, 0.0193339, 0.1191920, 0.9503041];
const inv3 = (m: number[]) => {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
};
export const M_SRGB_INV = inv3(M_SRGB);
export const M16 = [0.401288, 0.650173, -0.051461, -0.250268, 1.204414, 0.045854, -0.002079, 0.048952, 0.953127];
export const M16_INV = inv3(M16);
const mul = (m: number[], v: number[]) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

/** 31x3 weights: XYZ = sum_k R_k * W_k, normalised so a perfect white reflector under the SPD has Y = 1. */
export function spdWeights(id: IlluminantId): Float64Array {
  const S = SPD[id], w = new Float64Array(BANDS * 3); let n = 0;
  for (let k = 0; k < BANDS; k++) n += S[k] * CMF_XYZ[k * 3 + 1];
  for (let k = 0; k < BANDS; k++) for (let c = 0; c < 3; c++) w[k * 3 + c] = (S[k] * CMF_XYZ[k * 3 + c]) / n;
  return w;
}
export const whiteXYZ = (id: IlluminantId): number[] => { const w = spdWeights(id), o = [0, 0, 0]; for (let k = 0; k < BANDS; k++) for (let c = 0; c < 3; c++) o[c] += w[k * 3 + c]; return o; };

/** CAT16 matrix (3x3 in XYZ) adapting from the illuminant's white to D65's white with degree D (D=1 full, D=0.5 half). */
export function cat16Matrix(id: IlluminantId, D: number): number[] {
  const d = clampD(D), s = mul(M16, whiteXYZ(id)), t = mul(M16, whiteXYZ('D65')), g = [0, 1, 2].map((i) => d * (t[i] / s[i]) + 1 - d);
  const diagM = M16.map((v, idx) => v * g[Math.floor(idx / 3)]); // diag(g) * M16
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) out[r * 3 + c] += M16_INV[r * 3 + k] * diagM[k * 3 + c];
  return out;
}

let coeffs: Float32Array | null = null;
export function jhCoefficients(): Float32Array {
  if (coeffs) return coeffs;
  const bin = typeof atob === 'function' ? atob(JH_COEFF_B64) : Buffer.from(JH_COEFF_B64, 'base64').toString('binary');
  const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return (coeffs = new Float32Array(u.buffer));
}

const lin = (e: number) => (e <= 0.04045 ? e / 12.92 : ((e + 0.055) / 1.055) ** 2.4);
export const encode = (l: number) => (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);

/** Trilinear interpolation of sigmoid coefficients at sRGB-encoded (r,g,b) in [0,1] (what the shader does with texelFetch). */
export function coeffAt(r: number, g: number, b: number, out: number[] = [0, 0, 0]): number[] {
  const C = jhCoefficients(), G = JH_GRID, p = [r, g, b].map((v) => Math.min(1, Math.max(0, v)) * (G - 1));
  const i0 = p.map((v) => Math.min(G - 2, Math.floor(v))), f = p.map((v, i) => v - i0[i]);
  out[0] = out[1] = out[2] = 0;
  for (let corner = 0; corner < 8; corner++) {
    const dr = corner & 1, dg = (corner >> 1) & 1, db = (corner >> 2) & 1;
    const w = (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2]);
    const idx = (((i0[0] + dr) * G + (i0[1] + dg)) * G + (i0[2] + db)) * 3;
    out[0] += w * C[idx]; out[1] += w * C[idx + 1]; out[2] += w * C[idx + 2];
  }
  return out;
}
export const reflectance = (c: number[], k: number) => { const l = k / (BANDS - 1), x = c[0] * l * l + c[1] * l + c[2]; return 0.5 + x / (2 * Math.sqrt(1 + x * x)); };

export interface LightSetup { id: IlluminantId; D: number; weights: Float64Array; weightsD65: Float64Array; cat: number[] }
export function lightSetup(id: IlluminantId, D = DEFAULT_D): LightSetup { return { id, D: clampD(D), weights: spdWeights(id), weightsD65: spdWeights('D65'), cat: cat16Matrix(id, D) }; }

/** Linear-sRGB colour as seen under `setup`, before any gamut handling (may leave [0,1] for saturated colours). */
export function relightLinear(rgbLin: [number, number, number], s: LightSetup): [number, number, number] {
  if (s.id === 'D65') return [rgbLin[0], rgbLin[1], rgbLin[2]]; // exact identity
  const c = coeffAt(encode(rgbLin[0]), encode(rgbLin[1]), encode(rgbLin[2])), xi = [0, 0, 0], xd = [0, 0, 0];
  for (let k = 0; k < BANDS; k++) { const R = reflectance(c, k); for (let j = 0; j < 3; j++) { xi[j] += R * s.weights[k * 3 + j]; xd[j] += R * s.weightsD65[k * 3 + j]; } }
  const a = mul(s.cat, xi), delta = [a[0] - xd[0], a[1] - xd[1], a[2] - xd[2]], d = mul(M_SRGB_INV, delta);
  return [rgbLin[0] + d[0], rgbLin[1] + d[1], rgbLin[2] + d[2]];
}

/** Luminance-preserving gamut compression: pulls chroma toward the pixel's own grey until every channel is in [0,1]. Never clamps channels independently. */
export function compressGamut(p: [number, number, number]): { rgb: [number, number, number]; compressed: boolean } {
  const Y = 0.2126729 * p[0] + 0.7151522 * p[1] + 0.072175 * p[2], y = Math.min(1, Math.max(0, Y));
  let t = 1;
  for (let i = 0; i < 3; i++) {
    const v = p[i], dv = v - y;
    if (v > 1 && dv > 0) t = Math.min(t, (1 - y) / dv); else if (v < 0 && dv < 0) t = Math.min(t, (0 - y) / dv);
  }
  if (t >= 1) return { rgb: [p[0], p[1], p[2]], compressed: false };
  return { rgb: [y + t * (p[0] - y), y + t * (p[1] - y), y + t * (p[2] - y)].map((v) => Math.min(1, Math.max(0, v))) as [number, number, number], compressed: true };
}

/** sRGB-encoded 0..1 in -> sRGB-encoded 0..1 out. */
export function relightEncoded(rgb: [number, number, number], s: LightSetup): [number, number, number] {
  const l = relightLinear([lin(rgb[0]), lin(rgb[1]), lin(rgb[2])], s), g = compressGamut(l).rgb;
  return [encode(g[0]), encode(g[1]), encode(g[2])];
}

export function relightImage(img: ImageData, s: LightSetup): Uint8ClampedArray {
  const out = new Uint8ClampedArray(img.data.length), cache = new Map<number, [number, number, number]>();
  for (let i = 0; i < img.data.length; i += 4) {
    const key = (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2];
    let v = cache.get(key);
    if (!v) { v = relightEncoded([img.data[i] / 255, img.data[i + 1] / 255, img.data[i + 2] / 255], s); cache.set(key, v); }
    out[i] = Math.round(v[0] * 255); out[i + 1] = Math.round(v[1] * 255); out[i + 2] = Math.round(v[2] * 255); out[i + 3] = img.data[i + 3];
  }
  return out;
}
