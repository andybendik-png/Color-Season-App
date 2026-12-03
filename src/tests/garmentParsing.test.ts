import { describe, expect, it } from 'vitest';
import { conventionLabels, listGarments, pickGarment, PARSE, selfieLabels } from '../engine/garmentParsing';

const W = 100, H = 100;
/** Person-like layout: face, sweater with a hand on it, trousers below (touching the sweater), background around. */
function scene() {
  const p = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let c: number = PARSE.BG;
    if (y < 25 && x > 35 && x < 65) c = PARSE.FACE;
    else if (y >= 25 && y < 65 && x > 20 && x < 80) c = PARSE.UPPER;
    else if (y >= 65 && x > 30 && x < 70) c = PARSE.PANTS;
    if (y >= 40 && y < 55 && x >= 45 && x < 60) c = PARSE.LARM; // a hand resting on the sweater
    p[y * W + x] = c;
  }
  return p;
}

describe('garment parsing helpers', () => {
  it('picks the item under the circle, and nothing when the circle is on skin or background', () => {
    const p = scene();
    expect(pickGarment(p, W, H, { cx: 30, cy: 35, r: 8 })).toBe(PARSE.UPPER);
    expect(pickGarment(p, W, H, { cx: 50, cy: 80, r: 8 })).toBe(PARSE.PANTS);
    expect(pickGarment(p, W, H, { cx: 50, cy: 10, r: 6 })).toBeNull();
    expect(pickGarment(p, W, H, { cx: 5, cy: 5, r: 6 })).toBeNull();
  });
  it('the picked item excludes the hand, the face and the trousers (which touch it)', () => {
    const p = scene();
    const l = conventionLabels(p, W, H, PARSE.UPPER, 0);
    expect(l[47 * W + 50]).toBe(3);  // hand = skin
    expect(l[10 * W + 50]).toBe(3);  // face = skin
    expect(l[80 * W + 50]).toBe(5);  // trousers = other clothes
    expect(l[35 * W + 30]).toBe(4);  // sweater
  });
  it('erosion removes the item\'s boundary pixels', () => {
    const p = scene();
    const a = conventionLabels(p, W, H, PARSE.UPPER, 0), b = conventionLabels(p, W, H, PARSE.UPPER, 2);
    const n = (l: Uint8Array) => l.reduce((t, v) => t + (v === 4 ? 1 : 0), 0);
    expect(n(b)).toBeLessThan(n(a));
    expect(b[35 * W + 30]).toBe(4);
    expect(b[25 * W + 30]).toBe(5);
  });
  it('lists each item once, largest first, with an interior seed', () => {
    const items = listGarments(scene(), W, H);
    expect(items.map((i) => i.name)).toEqual(['Top', 'Trousers']);
    for (const it of items) expect(it.mask[it.seed.y * W + it.seed.x]).toBe(1);
  });
  it('left and right shoes are one item class', () => {
    const p = new Uint8Array(W * H);
    for (let y = 80; y < 95; y++) for (let x = 10; x < 40; x++) p[y * W + x] = PARSE.LSHOE;
    for (let y = 80; y < 95; y++) for (let x = 40; x < 70; x++) p[y * W + x] = PARSE.RSHOE;
    const items = listGarments(p, W, H);
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('Shoes');
  });
});

describe('selfieLabels (one model for the whole app)', () => {
  it('maps garment classes to the selfie convention used by the collage and photo reader', () => {
    const { BG, HAT, HAIR, SUNGLASSES, UPPER, SKIRT, PANTS, DRESS, BELT, LSHOE, RSHOE, FACE, LLEG, RLEG, LARM, RARM, BAG, SCARF } = PARSE;
    const src = Uint8Array.from([BG, HAT, HAIR, SUNGLASSES, UPPER, SKIRT, PANTS, DRESS, BELT, LSHOE, RSHOE, FACE, LLEG, RLEG, LARM, RARM, BAG, SCARF]);
    expect(Array.from(selfieLabels(src))).toEqual([0, 5, 1, 5, 4, 4, 4, 4, 4, 4, 4, 3, 2, 2, 2, 2, 5, 4]);
  });
});
