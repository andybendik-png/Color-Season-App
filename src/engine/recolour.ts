import { describeHex } from './colourConversion';

/** Pure helpers for the "season fitting colours" collage. No DOM except the ImageData the caller passes in. */

export interface Swatch { name: string; hex: string }

const ok = (hex: string) => describeHex(hex).oklab;
const dist = (a: { L: number; a: number; b: number }, b: { L: number; a: number; b: number }) => Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);

function rng(seed: number) {
  let s = (seed >>> 0) || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/**
 * Choose `n` palette colours near `anchorHex`.
 * variety 0 = the n closest colours; 100 = n colours spread across the whole palette (farthest-point picking).
 * Between, the candidate pool grows from n towards the full palette, then farthest-point picking is applied inside it,
 * starting from the closest colour. `seed` shuffles which colours of equal standing are tried first.
 */
export function pickColours(palette: Swatch[], n: number, anchorHex: string | null, variety: number, seed = 1): Swatch[] {
  const uniq = palette.filter((p, i, a) => a.findIndex((q) => q.hex.toLowerCase() === p.hex.toLowerCase()) === i);
  n = Math.max(0, Math.min(n, uniq.length));
  if (!n) return [];
  const rand = rng(seed);
  const anchor = anchorHex ? ok(anchorHex) : null;
  const scored = uniq.map((p) => ({ p, lab: ok(p.hex), d: anchor ? dist(ok(p.hex), anchor) : rand() }));
  scored.sort((a, b) => a.d - b.d);
  const pool = scored.slice(0, n + Math.round((Math.min(100, Math.max(0, variety)) / 100) * (scored.length - n)));
  if (pool.length <= n || variety <= 0) return scored.slice(0, n).map((x) => x.p);
  const chosen = [pool[0]];
  const rest = pool.slice(1);
  while (chosen.length < n && rest.length) {
    let bi = 0, bd = -1;
    rest.forEach((c, i) => {
      const m = Math.min(...chosen.map((x) => dist(x.lab, c.lab))) + rand() * 1e-4;
      if (m > bd) { bd = m; bi = i; }
    });
    chosen.push(rest.splice(bi, 1)[0]);
  }
  return chosen.sort((a, b) => a.d - b.d).map((x) => x.p);
}

/** Auto grid: columns for n tiles at a given aspect (w/h) so the whole collage is roughly 4:3 or squarer. */
export function autoColumns(n: number, aspect: number): number {
  if (n <= 1) return 1;
  return Math.max(1, Math.min(n, Math.round(Math.sqrt((n * 1.3) / Math.max(0.4, aspect)))));
}

const lut = (() => { const t = new Float32Array(256); for (let i = 0; i < 256; i++) { const c = i / 255; t[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; } return t; })();
const toSrgb8 = (c: number) => { const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(v * 255))); };
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Recolour the region of `src` that is close to `fromHex` into `toHex`, in OKLab.
 * The mask is soft (pixels near `fromHex` in colour), so shading and texture are kept (L and chroma offsets are preserved)
 * while other parts of the picture (skin, background) stay as they are. This is an approximation: items whose colour
 * is similar to the background will bleed.
 * `tolerance` 0..1 widens the mask. Returns a new ImageData of the same size.
 */
export function recolourImage(src: ImageData, fromHex: string, toHex: string, tolerance = 0.5): ImageData {
  const p = ok(fromHex), t = ok(toHex);
  const out = new ImageData(src.width, src.height);
  const t1 = 0.03 + 0.07 * tolerance, t2 = 0.08 + 0.2 * tolerance;
  const d = src.data, o = out.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = lut[d[i]], g = lut[d[i + 1]], b = lut[d[i + 2]];
    const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
    const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
    const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
    const dd = Math.hypot(0.8 * (L - p.L), A - p.a, B - p.b);
    const w = 1 - smooth(t1, t2, dd);
    if (w <= 0.001) { o[i] = d[i]; o[i + 1] = d[i + 1]; o[i + 2] = d[i + 2]; o[i + 3] = d[i + 3]; continue; }
    const L2 = Math.min(1, Math.max(0, t.L + (L - p.L))), A2 = t.a + (A - p.a), B2 = t.b + (B - p.b);
    const l2 = (L2 + 0.3963377774 * A2 + 0.2158037573 * B2) ** 3;
    const m2 = (L2 - 0.1055613458 * A2 - 0.0638541728 * B2) ** 3;
    const s2 = (L2 - 0.0894841775 * A2 - 1.291485548 * B2) ** 3;
    const R = 4.0767416621 * l2 - 3.3077115913 * m2 + 0.2309699292 * s2;
    const G = -1.2684380046 * l2 + 2.6097574011 * m2 - 0.3413193965 * s2;
    const Bl = -0.0041960863 * l2 - 0.7034186147 * m2 + 1.707614701 * s2;
    o[i] = Math.round(d[i] * (1 - w) + toSrgb8(R) * w);
    o[i + 1] = Math.round(d[i + 1] * (1 - w) + toSrgb8(G) * w);
    o[i + 2] = Math.round(d[i + 2] * (1 - w) + toSrgb8(Bl) * w);
    o[i + 3] = d[i + 3];
  }
  return out;
}
