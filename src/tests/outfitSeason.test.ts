import { describe, it, expect } from 'vitest';
import { outfitSeason, jitterStability, autoLightingGains, blendOutfits } from '../engine/outfitSeason';
import { hexToSrgb } from '../engine/colourConversion';
import { analyseHex } from '../engine/seasonalMatching';

const W = 120, H = 120;
function image(colourAt: (x: number, y: number) => string, castRgb: [number, number, number] = [1, 1, 1]) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const s = hexToSrgb(colourAt(x, y)), i = (y * W + x) * 4;
    d[i] = Math.min(255, s[0] * 255 * castRgb[0]); d[i + 1] = Math.min(255, s[1] * 255 * castRgb[1]); d[i + 2] = Math.min(255, s[2] * 255 * castRgb[2]); d[i + 3] = 255;
  }
  return d;
}
const allClothes = () => new Uint8Array(W * H).fill(4);
// two real palette colours from different seasons
const A = '#6D7F98', B = '#C2763A';

describe('outfit season', () => {
  it('a half/half garment gives a split estimate, not a single winner', () => {
    const o = outfitSeason(image((x) => (x < W / 2 ? A : B)), W, H, allClothes(), { cx: 30, cy: 60, r: 15 })!;
    expect(o.region).toBe('garment');
    expect(o.clusters.length).toBeGreaterThanOrEqual(2);
    const sa = analyseHex(A).best.season.id, sb = analyseHex(B).best.season.id;
    expect(sa).not.toBe(sb);
    expect(o.shares[sa]).toBeGreaterThan(0.15);
    expect(o.shares[sb]).toBeGreaterThan(0.15);
    expect(Object.values(o.shares).reduce((t, v) => t + v, 0)).toBeCloseTo(1, 5);
  });
  it('moving the circle does not change the outfit result on a garment', () => {
    const st = jitterStability(image((x) => (x < W / 2 ? A : B)), W, H, allClothes(), { cx: 60, cy: 60, r: 14 })!;
    expect(st.agreement).toBe(1);
    expect(st.worstShareChange).toBeLessThan(0.02);
  });
  it('a single-colour garment is dominated by that colour\'s season', () => {
    const o = outfitSeason(image(() => A), W, H, allClothes(), { cx: 60, cy: 60, r: 14 })!;
    expect(o.top.id).toBe(analyseHex(A).best.season.id);
    expect(o.clusters).toHaveLength(1);
  });
  it('falls back to the circle when there is no clothes mask', () => {
    const o = outfitSeason(image((x) => (x < W / 2 ? A : B)), W, H, null, { cx: 30, cy: 60, r: 10 })!;
    expect(o.region).toBe('circle');
    expect(o.clusters).toHaveLength(1);
  });
  it('automatically removes a colour cast from the background (no manual setting)', () => {
    const labels = new Uint8Array(W * H); // left third background (0), rest clothes
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) labels[y * W + x] = x < 40 ? 0 : 4;
    const img = (cast: [number, number, number]) => image((x) => (x < 40 ? '#B8B8B8' : '#8A8F98'), cast);
    const { gains } = autoLightingGains(img([1.15, 1, 0.85]), W, H, labels);
    expect(gains[0]).toBeLessThan(1);
    expect(gains[2]).toBeGreaterThan(1);
    const neutral = outfitSeason(img([1, 1, 1]), W, H, labels, { cx: 80, cy: 60, r: 12 })!;
    const warm = outfitSeason(img([1.15, 1, 0.85]), W, H, labels, { cx: 80, cy: 60, r: 12 })!;
    const noFix = outfitSeason(img([1.15, 1, 0.85]), W, H, labels, { cx: 80, cy: 60, r: 12 }, { auto: false })!;
    const dist = (a: string, b: string) => { const x = hexToSrgb(a), y = hexToSrgb(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
    expect(dist(warm.clusters[0].hex, neutral.clusters[0].hex)).toBeLessThan(dist(noFix.clusters[0].hex, neutral.clusters[0].hex));
  });
  it('judges only the garment under the circle, not other clothes in the frame', () => {
    const labels = new Uint8Array(W * H); // left garment, gap of background, right garment
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) labels[y * W + x] = x < 50 || x >= 70 ? 4 : 0;
    const img = image((x) => (x < 60 ? A : B));
    const left = outfitSeason(img, W, H, labels, { cx: 25, cy: 60, r: 12 })!;
    const right = outfitSeason(img, W, H, labels, { cx: 95, cy: 60, r: 12 })!;
    expect(left.clusters).toHaveLength(1);
    expect(left.top.id).toBe(analyseHex(A).best.season.id);
    expect(right.top.id).toBe(analyseHex(B).best.season.id);
  });
  it('a T-shirt showing under a larger shirt counts by area', () => {
    const img = image((_x, y) => (y > 100 ? B : A)); // ~17% T-shirt strip under the shirt, one clothes region
    const o = outfitSeason(img, W, H, allClothes(), { cx: 60, cy: 40, r: 14 })!;
    expect(o.top.id).toBe(analyseHex(A).best.season.id);
    expect(o.clusters[0].share).toBeGreaterThan(0.7); // the larger shirt dominates by area
    expect(o.clusters.length).toBe(2);
  });
  it('blending recent frames keeps shares summing to 1', () => {
    const a = outfitSeason(image(() => A), W, H, allClothes(), { cx: 60, cy: 60, r: 14 })!;
    const b = outfitSeason(image(() => B), W, H, allClothes(), { cx: 60, cy: 60, r: 14 })!;
    const m = blendOutfits([a, b])!;
    expect(Object.values(m.shares).reduce((t, v) => t + v, 0)).toBeCloseTo(1, 5);
  });
});

describe('shading merge', () => {
  const run = (a: [number, number, number], b: [number, number, number]) => {
    const w = 40, h = 40, d = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) { const c = (i % w) < 20 ? a : b; d.set([...c, 255], i * 4); }
    return outfitSeason(d, w, h, null, { cx: 20, cy: 20, r: 30 })!;
  };
  it('a lit and a shaded side of one fabric are one colour', () => { expect(run([90, 120, 170], [60, 82, 120]).clusters).toHaveLength(1); });
  it('black and white stripes stay two colours', () => { expect(run([20, 20, 20], [240, 240, 240]).clusters).toHaveLength(2); });
});
