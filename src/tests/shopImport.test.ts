import { describe, it, expect } from 'vitest';
import { garmentHexFromPixels, garmentReading } from '../engine/garmentColour';
import { parseShopFile, shopId } from '../storage/shopStore';

function img(w: number, h: number, bg: [number, number, number], fg: [number, number, number]) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const inside = x > w * 0.2 && x < w * 0.8 && y > h * 0.15 && y < h * 0.85;
    const c = inside ? fg : bg;
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
  }
  return d;
}

describe('garmentHexFromPixels', () => {
  it('returns the garment colour, ignoring a white backdrop', () => {
    expect(garmentHexFromPixels(img(40, 60, [255, 255, 255], [90, 120, 150]), 40, 60, null)).toBe('#5A7896');
  });
});

describe('garmentReading', () => {
  it('picks the shirt, not the tie', () => {
    const w = 60, h = 80, d = img(w, h, [255, 255, 255], [90, 120, 150]);
    for (let y = 30; y < 55; y++) for (let x = 27; x < 33; x++) { const i = (y * w + x) * 4; d[i] = 170; d[i + 1] = 30; d[i + 2] = 40; }
    const r = garmentReading(d, w, h, null);
    expect(r.hex).toBe('#5A7896');
    const px = Math.floor(r.x * w), py = Math.floor(r.y * h), i = (py * w + px) * 4;
    expect([d[i], d[i + 1], d[i + 2]]).toEqual([90, 120, 150]); // picker lands on shirt cloth
  });
});

describe('garmentReading options', () => {
  const w = 60, h = 80, d = img(w, h, [255, 255, 255], [90, 120, 150]);
  for (let y = 25; y < 60; y++) for (let x = 24; x < 36; x++) { const i = (y * w + x) * 4; d[i] = 170; d[i + 1] = 30; d[i + 2] = 40; }
  it('defaults to the largest colour', () => { expect(garmentReading(d, w, h, null).hex).toBe('#5A7896'); });
  it('can take the second or the darkest colour', () => {
    expect(garmentReading(d, w, h, null, { cluster: 'second' }).hex).toBe('#AA1E28');
    expect(garmentReading(d, w, h, null, { cluster: 'darkest' }).hex).toBe('#AA1E28');
    expect(garmentReading(d, w, h, null, { cluster: 'lightest' }).hex).toBe('#5A7896');
  });
  it('centre area ignores the clothes mask', () => {
    const labels = new Uint8Array(w * h); for (let k = 0; k < w * 10; k++) labels[k] = 4; // mask only covers a top strip of white
    expect(garmentReading(d, w, h, labels, { area: 'centre' }).hex).toBe('#5A7896');
  });
});

describe('parseShopFile', () => {
  const ok = { format: 'colour-scanner-shop', store: 'hm.com', products: [
    { title: 'Shirt', price: '199 kr', link: 'https://hm.com/p/1', img: 'data:image/jpeg;base64,AAAA' },
    { title: 'Bad link', link: 'javascript:alert(1)', img: 'data:image/jpeg;base64,AAAA' },
    { title: 'Bad img', link: 'https://hm.com/p/2', img: 'https://evil/x.jpg' },
  ] };
  it('keeps only safe items', () => {
    const f = parseShopFile(JSON.stringify(ok));
    expect(f.products).toHaveLength(1);
    expect(f.products[0].link).toBe('https://hm.com/p/1');
  });
  it('rejects other json', () => { expect(() => parseShopFile('{"a":1}')).toThrow(); });
  it('shopId is stable and distinct', () => {
    expect(shopId('a', 'x')).toBe(shopId('a', 'x'));
    expect(shopId('a', 'x')).not.toBe(shopId('a', 'y'));
  });
});
