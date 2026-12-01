import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { SEG, SEG_NAMES, STUDIO_CLASSES, extractStudioMasks, isCategory, maskArea, protectionMask } from '../engine/tryon/labels';
import { applyWhiteBalance, estimateWhiteBalance, extractTwinFeatures, mergeTwin } from '../engine/tryon/twin';
import { gateGarment, saliencyMask } from '../engine/tryon/gatekeeper';
import { upsampleLabels } from '../engine/tryon/segformerClient';
import { cachedModel, getGarment, getTwin, listGarments, putGarment, putTwin, type GarmentRecord } from '../storage/wardrobe';
import { subjectFrom } from '../engine/faceGarmentRanking';
import { hexToOklch } from '../engine/oklchSeasons';

if (typeof (globalThis as { ImageData?: unknown }).ImageData === 'undefined') {
  (globalThis as unknown as { ImageData: unknown }).ImageData = class { data: Uint8ClampedArray; constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); } };
}
const hexRgb = (h: string): [number, number, number] => [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16)) as [number, number, number];
const W = 120, H = 160;
/** person scene: hair on top, face, neck (labelled background, like the real model), upper clothes, pants */
function person(top = '#6f8aa6', bg = '#d9d9d9') {
  const img = new ImageData(W, H), lab = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = y * W + x; let c: number = SEG.BG, hex = bg;
    if (x > 40 && x < 80 && y > 8 && y < 24) { c = SEG.HAIR; hex = '#3a2a22'; }
    if (x > 45 && x < 75 && y >= 24 && y < 52) { c = SEG.FACE; hex = '#d8a98a'; }
    if (x > 52 && x < 68 && y >= 52 && y < 62) { c = SEG.BG; hex = '#cf9f82'; } // neck: skin-coloured, not a class
    if (x > 25 && x < 95 && y >= 62 && y < 110) { c = SEG.UPPER; hex = top; }
    if (x > 30 && x < 90 && y >= 110 && y < 155) { c = SEG.PANTS; hex = '#2f3550'; }
    labels(k, c); img.data.set([...hexRgb(hex), 255], k * 4);
  }
  function labels(k: number, c: number) { lab[k] = c; }
  return { img, lab };
}

describe('M1 · SegFormer label mapping', () => {
  it('uses the 18-class mattmdjaga/segformer_b2_clothes map for the six studio classes', () => {
    expect(SEG_NAMES.length).toBe(18);
    expect(STUDIO_CLASSES).toEqual({ hair: 2, upper_clothes: 4, skirt: 5, pants: 6, dress: 7, face: 11 });
    for (const [name, id] of Object.entries(STUDIO_CLASSES)) expect(SEG_NAMES[id]).toBe(name === 'upper_clothes' ? 'upper_clothes' : name);
    const { lab } = person(), m = extractStudioMasks(lab);
    expect(maskArea(m.face)).toBeGreaterThan(500); expect(maskArea(m.hair)).toBeGreaterThan(300); expect(maskArea(m.upper_clothes)).toBeGreaterThan(2000);
    expect(maskArea(m.pants)).toBeGreaterThan(1000); expect(maskArea(m.dress)).toBe(0); expect(maskArea(m.skirt)).toBe(0);
  });
  it('accepts only tops | bottoms | one-pieces', () => {
    expect(['tops', 'bottoms', 'one-pieces'].every(isCategory)).toBe(true);
    expect(isCategory('outerwear')).toBe(false); expect(isCategory('')).toBe(false); expect(isCategory(undefined)).toBe(false);
  });
  it('upsamples a low-res label map to the image size by nearest neighbour', () => {
    const up = upsampleLabels(new Uint8Array([1, 2, 3, 4]), 2, 2, 4, 4);
    expect(Array.from(up.slice(0, 4))).toEqual([1, 1, 2, 2]); expect(Array.from(up.slice(12))).toEqual([3, 3, 4, 4]);
  });
});

describe('M1 · protection mask = face ∪ hair, feathered, never the neck', () => {
  const { lab } = person(), pm = protectionMask(lab, W, H, 4);
  it('is 1 inside face and hair', () => { for (let k = 0; k < lab.length; k++) if (lab[k] === SEG.FACE || lab[k] === SEG.HAIR) expect(pm[k]).toBe(1); });
  it('is 0 on the neck, the collar zone, clothes and arms', () => {
    for (let y = 53; y < 62; y++) for (let x = 53; x < 68; x++) expect(pm[y * W + x]).toBe(0); // neck
    for (let k = 0; k < lab.length; k++) if (lab[k] === SEG.UPPER || lab[k] === SEG.PANTS) expect(pm[k]).toBe(0);
  });
  it('feathers outward above the chin (soft values exist) and stays within [0,1]', () => {
    let soft = 0; for (let k = 0; k < pm.length; k++) { expect(pm[k]).toBeGreaterThanOrEqual(0); expect(pm[k]).toBeLessThanOrEqual(1); if (pm[k] > 0 && pm[k] < 1) soft++; }
    expect(soft).toBeGreaterThan(50);
  });
});

describe('M1 · reference twin', () => {
  it('gray-world white balance neutralises a warm cast to D65 grey', () => {
    const warm = new ImageData(60, 60); for (let k = 0; k < 3600; k++) warm.data.set([Math.min(255, 150 * 1.18), 150, 150 * 0.8, 255], k * 4);
    const out = applyWhiteBalance(warm, estimateWhiteBalance(warm));
    expect(Math.abs(out.data[0] - out.data[1])).toBeLessThanOrEqual(2); expect(Math.abs(out.data[2] - out.data[1])).toBeLessThanOrEqual(2);
  });
  it('extracts L_skin, C_skin, h_skin, L_hair and ΔL_user from the face and hair masks', () => {
    const { img, lab } = person(), r = extractTwinFeatures(img, lab)!;
    expect(r.features.L_skin).toBeGreaterThan(0.7); expect(r.features.L_skin).toBeLessThan(0.85); expect(r.features.C_skin).toBeGreaterThan(0.05);
    expect(r.features.L_hair!).toBeLessThan(0.35); expect(r.features.dL_user!).toBeCloseTo(r.features.L_skin - r.features.L_hair!, 5);
  });
  it('merges several views into one subject (front weighs most)', () => {
    const a = { L_skin: 0.8, C_skin: 0.06, h_skin: 50, L_hair: 0.3, dL_user: 0.5 }, b = { ...a, L_skin: 0.7, dL_user: 0.4 };
    const s = mergeTwin({ front: a, left_45: a, right_45: b })!; expect(s.skin.L).toBeCloseTo(0.8, 5); expect(s.deltaLUser).toBeCloseTo(0.5, 5);
    expect(mergeTwin({})).toBeNull();
  });
});

describe('M1 · zero-GPU gatekeeper', () => {
  const subject = subjectFrom({ L: 0.78, C: 0.06, h: 55 }, 0.3, 'test');
  it('passes an in-palette garment and fails a banned-zone one (Soft Summer)', () => {
    const good = person('#7d93a8'), bad = person('#e8731a');
    const g = gateGarment(good.img, 'tops', 'soft-summer', subject, good.lab)!, b = gateGarment(bad.img, 'tops', 'soft-summer', subject, bad.lab)!;
    expect(g.pass).toBe(true); expect(g.score).toBeGreaterThanOrEqual(60); expect(g.segmentation).toBe('segformer');
    expect(b.pass).toBe(false); expect(b.score).toBeLessThan(g.score); expect(b.reason.length).toBeGreaterThan(5);
    expect(b.best && hexToOklch(b.best.hex).C).toBeTruthy();
  });
  it('white-balances the garment before scoring (a warm cast does not fail a cool grey-blue top)', () => {
    const p = person('#7d93a8', '#e0d2b8'); // warm-cast background
    const r = gateGarment(p.img, 'tops', 'soft-summer', subject, p.lab)!; expect(Math.abs(r.dominant.L - hexToOklch('#7d93a8').L)).toBeLessThan(0.02);
  });
  it('falls back to foreground saliency for a flat-lay and reads its colour', () => {
    const f = new ImageData(100, 100); for (let k = 0; k < 10000; k++) { const x = k % 100, y = (k - x) / 100, inside = x > 20 && x < 80 && y > 15 && y < 85; f.data.set([...hexRgb(inside ? '#7d93a8' : '#fafafa'), 255], k * 4); }
    expect(maskArea(saliencyMask(f))).toBeGreaterThan(2500);
    const r = gateGarment(f, 'tops', 'soft-summer', subject, null)!; expect(r.segmentation).toBe('saliency'); expect(r.pass).toBe(true);
  });
  it('scores in under 150 ms for a 512×512 photo', () => {
    const big = new ImageData(512, 512), lab = new Uint8Array(512 * 512).fill(SEG.UPPER); for (let k = 0; k < 512 * 512; k++) big.data.set([125 + (k % 7), 147, 168, 255], k * 4);
    gateGarment(big, 'tops', 'soft-summer', subject, lab); // warm
    const r = gateGarment(big, 'tops', 'soft-summer', subject, lab)!; expect(r.ms).toBeLessThan(150);
  });
});

describe('M1 · IndexedDB round trip', () => {
  it('persists and reads back a garment (Blob, metadata) and the twin', async () => {
    const rec: GarmentRecord = { id: 'g1', name: 'Blue tee', category: 'tops', createdAt: 5, image: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), w: 10, h: 12,
      gate: { season: 'soft-summer', score: 88, pass: true, reason: 'ok', hex: '#7d93a8', L: 0.64, C: 0.05, h: 250, best: null } };
    await putGarment(rec);
    const back = (await getGarment('g1'))!; expect(back.name).toBe('Blue tee'); expect(back.gate.score).toBe(88); expect(back.image.size).toBe(3);
    expect((await listGarments()).map((g) => g.id)).toContain('g1');
    await putTwin({ id: 'twin', updatedAt: 1, views: { front: { image: new Blob([new Uint8Array(2)]), w: 1, h: 1, features: { L_skin: 0.8, C_skin: 0.05, h_skin: 50, L_hair: 0.3, dL_user: 0.5 } } } });
    expect((await getTwin())!.views.front!.features!.L_skin).toBe(0.8);
  });
  it('caches model bytes once and serves them from IndexedDB afterwards', async () => {
    let calls = 0; const f = (async () => { calls++; return new Response(new Uint8Array([9, 8, 7])); }) as unknown as typeof fetch;
    const a = await cachedModel('m', 'v1', 'x', f), b = await cachedModel('m', 'v1', 'x', f);
    expect(calls).toBe(1); expect(new Uint8Array(b)).toEqual(new Uint8Array([9, 8, 7])); expect(a.byteLength).toBe(3);
    await cachedModel('m', 'v2', 'x', f); expect(calls).toBe(2);
  });
});
