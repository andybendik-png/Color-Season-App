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

export interface RecolourPrep { apply: (toHex: string) => ImageData; fromHex: string; coverage: number; /** soft item mask (0..1), W*H */ mask: Float32Array; width: number; height: number }

const toOk = (R: number, G: number, B: number) => {
  const l_ = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m_ = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s_ = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_, 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_, 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_] as const;
};
const fromOk = (L: number, A: number, B: number) => {
  const l2 = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m2 = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s2 = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [toSrgb8(4.0767416621 * l2 - 3.3077115913 * m2 + 0.2309699292 * s2), toSrgb8(-1.2684380046 * l2 + 2.6097574011 * m2 - 0.3413193965 * s2), toSrgb8(-0.0041960863 * l2 - 0.7034186147 * m2 + 1.707614701 * s2)] as const;
};

function boxBlur(m: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(m.length), n = 2 * r + 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let k = -r; k <= r; k++) a += m[y * w + Math.min(w - 1, Math.max(0, x + k))]; tmp[y * w + x] = a / n; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let k = -r; k <= r; k++) a += tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]; m[y * w + x] = a / n; }
}

/**
 * Prepare a recolour of the item at `seed` (pixel coords in `src`). The mask is computed once and reused for every target colour:
 *  1. the "from" colour is the mean of the pixels around the seed (the real pixel colour, not the corrected estimate);
 *  2. a region is grown from the seed through pixels close to that colour (connected region, so a similar-coloured
 *     thing elsewhere in the picture is left alone);
 *  3. small enclosed holes (texture, creases) are filled and the edge is feathered.
 * Without a seed it falls back to a plain colour-distance mask over the whole image.
 * Shading and texture are kept by preserving each pixel's lightness/chroma offset from the from-colour.
 */
export function prepareRecolour(src: ImageData, fromHex: string, tolerance = 0.5, seed?: { x: number; y: number }, labels?: Uint8Array): RecolourPrep {
  const W = src.width, H = src.height, N = W * H, d = src.data;
  const L = new Float32Array(N), A = new Float32Array(N), B = new Float32Array(N);
  for (let k = 0; k < N; k++) { const o = toOk(lut[d[k * 4]], lut[d[k * 4 + 1]], lut[d[k * 4 + 2]]); L[k] = o[0]; A[k] = o[1]; B[k] = o[2]; }
  let pL: number, pA: number, pB: number;
  const sx = seed ? Math.min(W - 1, Math.max(0, Math.round(seed.x))) : 0, sy = seed ? Math.min(H - 1, Math.max(0, Math.round(seed.y))) : 0;
  if (seed) {
    const r = Math.max(2, Math.round(Math.min(W, H) / 60)); let a = 0, b = 0, c = 0, n = 0;
    for (let y = Math.max(0, sy - r); y <= Math.min(H - 1, sy + r); y++) for (let x = Math.max(0, sx - r); x <= Math.min(W - 1, sx + r); x++) { const k = y * W + x; a += L[k]; b += A[k]; c += B[k]; n++; }
    pL = a / n; pA = b / n; pB = c / n;
  } else { const p = ok(fromHex); pL = p.L; pA = p.a; pB = p.b; }
  const t1 = 0.025 + 0.06 * tolerance, t2 = 0.06 + 0.16 * tolerance;
  const dd = new Float32Array(N);
  for (let k = 0; k < N; k++) dd[k] = Math.hypot(0.8 * (L[k] - pL), A[k] - pA, B[k] - pB);

  const inM = new Uint8Array(N);
  const lab = labels && labels.length === N && seed ? labels : null, seedLab = lab ? lab[sy * W + sx] : 0;
  const okAt = (k: number) => dd[k] < t2 && (!lab || lab[k] === seedLab);
  if (seed) {
    const q = new Int32Array(N); let h = 0, t = 0;
    const s0 = sy * W + sx; inM[s0] = 1; q[t++] = s0;
    while (h < t) {
      const k = q[h++], x = k % W, y = (k - x) / W;
      if (x > 0 && !inM[k - 1] && okAt(k - 1)) { inM[k - 1] = 1; q[t++] = k - 1; }
      if (x < W - 1 && !inM[k + 1] && okAt(k + 1)) { inM[k + 1] = 1; q[t++] = k + 1; }
      if (y > 0 && !inM[k - W] && okAt(k - W)) { inM[k - W] = 1; q[t++] = k - W; }
      if (y < H - 1 && !inM[k + W] && okAt(k + W)) { inM[k + W] = 1; q[t++] = k + W; }
    }
  } else for (let k = 0; k < N; k++) if (dd[k] < t2) inM[k] = 1;

  const mask = new Float32Array(N);
  for (let k = 0; k < N; k++) if (inM[k]) mask[k] = 1 - smooth(t1, t2, dd[k]);
  if (seed) {
    // fill small enclosed holes (texture/creases inside the item)
    const seen = new Uint8Array(N), maxHole = Math.max(30, Math.round(N * 0.004)), stack: number[] = [];
    for (let s = 0; s < N; s++) {
      if (inM[s] || seen[s]) continue;
      const comp: number[] = []; let border = false; stack.push(s); seen[s] = 1;
      while (stack.length) {
        const k = stack.pop()!; comp.push(k); const x = k % W, y = (k - x) / W;
        if (x === 0 || y === 0 || x === W - 1 || y === H - 1) border = true;
        const nb = [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, y > 0 ? k - W : -1, y < H - 1 ? k + W : -1];
        for (const j of nb) if (j >= 0 && !inM[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
      if (!border && comp.length < maxHole) for (const k of comp) mask[k] = 0.85;
    }
  }
  boxBlur(mask, W, H, Math.max(1, Math.round(Math.min(W, H) / 150)));
  let cov = 0; for (let k = 0; k < N; k++) cov += mask[k] > 0.5 ? 1 : 0;
  const fromOut = fromOk(pL, pA, pB);
  const hex = '#' + fromOut.map((v) => v.toString(16).padStart(2, '0')).join('');

  return {
    fromHex: hex, coverage: cov / N, mask, width: W, height: H,
    apply(toHex: string) {
      const t = ok(toHex), out = new ImageData(W, H), o = out.data;
      for (let k = 0; k < N; k++) {
        const i = k * 4, w = mask[k];
        if (w <= 0.003) { o[i] = d[i]; o[i + 1] = d[i + 1]; o[i + 2] = d[i + 2]; o[i + 3] = d[i + 3]; continue; }
        const c = fromOk(Math.min(1, Math.max(0, t.L + (L[k] - pL))), t.a + (A[k] - pA), t.b + (B[k] - pB));
        o[i] = Math.round(d[i] * (1 - w) + c[0] * w); o[i + 1] = Math.round(d[i + 1] * (1 - w) + c[1] * w); o[i + 2] = Math.round(d[i + 2] * (1 - w) + c[2] * w); o[i + 3] = d[i + 3];
      }
      return out;
    },
  };
}

/** One-shot recolour without a seed (plain colour-distance mask over the whole image). */
export function recolourImage(src: ImageData, fromHex: string, toHex: string, tolerance = 0.5, seed?: { x: number; y: number }, labels?: Uint8Array): ImageData {
  return prepareRecolour(src, fromHex, tolerance, seed, labels).apply(toHex);
}
