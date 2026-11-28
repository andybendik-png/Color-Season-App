import { describe, it, expect } from 'vitest';
import { splitScreenshot } from '../engine/screenshotSplit';

function page(W: number, H: number, draw: (r: (x: number, y: number, w: number, h: number, c: number[]) => void) => void) {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  draw((x, y, w, h, c) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) { const k = (j * W + i) * 4; d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; } });
  return d;
}

describe('splitScreenshot', () => {
  const W = 300, H = 700;
  const grid = (fn?: (r: any, c: number, row: number) => void) => page(W, H, (r) => {
    for (let row = 0; row < 3; row++) for (let c = 0; c < 3; c++) {
      const x = 10 + c * 95, y = 20 + row * 220;
      r(x, y, 85, 150, [90 + c * 30, 120, 150]);          // picture
      r(x + 5, y + 160, 60, 8, [40, 40, 40]);             // title line
      r(x + 5, y + 175, 30, 8, [40, 40, 40]);             // price line
      fn?.(r, c, row);
    }
  });
  it('finds every picture in a 3x3 grid and ignores the text lines', () => {
    const b = splitScreenshot(grid(), W, H);
    expect(b).toHaveLength(9);
    expect(b[0].w).toBeGreaterThan(80); expect(b[0].h).toBeGreaterThanOrEqual(148); expect(b[0].h).toBeLessThanOrEqual(152);
  });
  it('keeps one picture whole when its photo has a white band inside', () => {
    const d = page(W, H, (r) => { r(10, 20, 85, 60, [90, 120, 150]); r(10, 92, 85, 60, [90, 120, 150]); });
    const b = splitScreenshot(d, W, H);
    expect(b).toHaveLength(1); expect(b[0].h).toBeGreaterThan(130);
  });
  it('honours a fixed column count', () => {
    expect(splitScreenshot(grid(), W, H, { columns: 3 })).toHaveLength(9);
  });
});
