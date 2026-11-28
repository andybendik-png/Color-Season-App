import { describe, expect, it } from 'vitest';
import { pickColours, autoColumns, recolourImage } from '../engine/recolour';

const pal = [['a', '#ff0000'], ['b', '#f00000'], ['c', '#00ff00'], ['d', '#0000ff'], ['e', '#ffff00'], ['f', '#e01010']].map(([name, hex]) => ({ name, hex }));
describe('collage helpers', () => {
  it('variety 0 gives the closest colours first', () => {
    const r = pickColours(pal, 3, '#ff0000', 0);
    expect(r.map((x) => x.name)).toEqual(['a', 'b', 'f']);
  });
  it('variety 100 spreads out and respects n, caps at palette size', () => {
    expect(pickColours(pal, 3, '#ff0000', 100).map((x) => x.name)).not.toEqual(['a', 'b', 'f']);
    expect(pickColours(pal, 99, null, 50)).toHaveLength(6);
  });
  it('autoColumns is sensible', () => { expect(autoColumns(1, 1)).toBe(1); expect(autoColumns(12, 1)).toBeGreaterThan(2); });
  it('recolours matching pixels only (feathered edge)', () => {
    const W = 40, d = new Uint8ClampedArray(W * 4);
    for (let x = 0; x < W; x++) d.set(x < 20 ? [200, 30, 30, 255] : [30, 30, 200, 255], x * 4);
    const src = { width: W, height: 1, data: d, colorSpace: 'srgb' } as ImageData;
    (globalThis as any).ImageData ??= class { width: number; height: number; data: Uint8ClampedArray; constructor(w: number, h: number) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } };
    const out = recolourImage(src, '#c81e1e', '#1e8c1e', 0.5);
    expect(out.data[5 * 4 + 1]).toBeGreaterThan(out.data[5 * 4]);
    expect([out.data[35 * 4], out.data[35 * 4 + 1], out.data[35 * 4 + 2]]).toEqual([30, 30, 200]);
  });

  it('seeded recolour leaves a separate same-coloured region alone', () => {
    const W = 30, d = new Uint8ClampedArray(W * 4);
    for (let x = 0; x < W; x++) d.set(x < 10 || x >= 20 ? [200, 30, 30, 255] : [30, 30, 200, 255], x * 4);
    const src = { width: W, height: 1, data: d, colorSpace: 'srgb' } as ImageData;
    const out = recolourImage(src, '#c81e1e', '#1e8c1e', 0.5, { x: 3, y: 0 });
    expect(out.data[3 * 4 + 1]).toBeGreaterThan(out.data[3 * 4]);
    expect([out.data[27 * 4], out.data[27 * 4 + 1], out.data[27 * 4 + 2]]).toEqual([200, 30, 30]);
  });
});
