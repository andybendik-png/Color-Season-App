import { describe, it, expect } from 'vitest';
import { garmentHexFromPixels } from '../engine/garmentColour';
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
