import { describe, expect, it } from 'vitest';
import { SEG, protectionMask } from '../engine/tryon/labels';
import { CHROMA_IQR_LIMIT, colourLock, deltaEOk, garmentStats, identityLock, oklchToLab } from '../engine/tryon/truthLocks';
import { mockTryOn, tryOn } from '../engine/tryon/tryonClient';
import { planSteps, tryOnOutfit } from '../engine/tryon/outfit';
import { TURNTABLE_ORDER, turntableFrame } from '../engine/tryon/turntable';
import { hexToOklch } from '../engine/oklchSeasons';
import { enc, linRgb } from '../engine/strictRecolour';

if (typeof (globalThis as { ImageData?: unknown }).ImageData === 'undefined') {
  (globalThis as unknown as { ImageData: unknown }).ImageData = class { data: Uint8ClampedArray; constructor(a: number | Uint8ClampedArray, public width: number, h?: number) { if (typeof a === 'number') { this.data = new Uint8ClampedArray(a * width * 4); this.width = a; (this as unknown as { height: number }).height = width; } else { this.data = a; (this as unknown as { height: number }).height = h!; } } };
}
const hexRgb = (h: string): [number, number, number] => [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16)) as [number, number, number];
const W = 120, H = 160;
function person(top = '#6f8aa6') {
  const img = new ImageData(W, H), lab = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = y * W + x; let c: number = SEG.BG, hex = '#d9d9d9';
    if (x > 40 && x < 80 && y > 8 && y < 24) { c = SEG.HAIR; hex = '#3a2a22'; }
    if (x > 45 && x < 75 && y >= 24 && y < 52) { c = SEG.FACE; hex = '#d8a98a'; }
    if (x > 52 && x < 68 && y >= 52 && y < 62) { hex = '#cf9f82'; } // neck: no SegFormer class
    if (x > 25 && x < 95 && y >= 62 && y < 110) { c = SEG.UPPER; hex = top; }
    if (x > 30 && x < 90 && y >= 110 && y < 155) { c = SEG.PANTS; hex = '#2f3550'; }
    lab[k] = c; img.data.set([...hexRgb(hex), 255], k * 4);
  }
  return { img, lab };
}
const solid = (w: number, h: number, hex: string) => { const d = new ImageData(w, h); for (let k = 0; k < w * h; k++) d.data.set([...hexRgb(hex), 255], k * 4); return d; };
const fromOklch = (L: number, C: number, h: number): [number, number, number] => { const r = linRgb(L, C * Math.cos((h * Math.PI) / 180), C * Math.sin((h * Math.PI) / 180)); return [enc(r[0]), enc(r[1]), enc(r[2])]; };

describe('M2 · identity lock', () => {
  const { img, lab } = person(), pm = protectionMask(lab, W, H, 4);
  // a "generative" render that wrecks everything: noise on all pixels
  const wrecked = new ImageData(W, H); for (let k = 0; k < W * H * 4; k++) wrecked.data[k] = (k * 37 + 11) % 256; for (let k = 0; k < W * H; k++) wrecked.data[k * 4 + 3] = 255;
  const out = identityLock(img, wrecked, pm);
  it('max_pixel_diff === 0 on face ∪ hair', () => {
    let maxDiff = 0, checked = 0;
    for (let k = 0; k < W * H; k++) if (lab[k] === SEG.FACE || lab[k] === SEG.HAIR || pm[k] === 1) { checked++; for (let c = 0; c < 3; c++) maxDiff = Math.max(maxDiff, Math.abs(out.data[k * 4 + c] - img.data[k * 4 + c])); }
    expect(checked).toBeGreaterThan(1000); expect(maxDiff).toBe(0);
  });
  it('leaves the neck and collar zone unlocked (the render shows through, no clipped collar)', () => {
    let free = 0; for (let y = 53; y < 62; y++) for (let x = 53; x < 68; x++) { const k = y * W + x; expect(pm[k]).toBe(0); for (let c = 0; c < 3; c++) expect(out.data[k * 4 + c]).toBe(wrecked.data[k * 4 + c]); free++; }
    expect(free).toBeGreaterThan(50);
  });
  it('rejects mismatched sizes', () => { expect(() => identityLock(img, new ImageData(5, 5), pm)).toThrow(); });
});

describe('M2 · variance-gated OKLab colour lock', () => {
  const target = hexToOklch('#7d93a8'), all = new Float32Array(40 * 40).fill(1);
  it('corrects a drifted solid garment to ΔE_OK ≤ 0.015 without moving lightness', () => {
    for (const [dh, dc] of [[18, 0.03], [-25, -0.015], [40, 0.05], [8, 0.02]]) {
      const drifted = solid(40, 40, '#000000'); const [r, g, b] = fromOklch(target.L, Math.max(0.01, target.C + dc), target.h + dh); for (let k = 0; k < 1600; k++) drifted.data.set([r, g, b, 255], k * 4);
      const before = garmentStats(drifted, all)!, res = colourLock(drifted, all, target);
      expect(res.skipped).toBeNull(); expect(res.applied).toBe(true);
      const after = garmentStats(res.image, all)!; expect(deltaEOk(after, oklchToLab(target))).toBeLessThanOrEqual(0.015);
      expect(Math.abs(after.L - before.L)).toBeLessThan(0.01);
    }
  });
  it('leaves an already-correct garment untouched', () => {
    const ok = solid(40, 40, '#7d93a8'), res = colourLock(ok, all, target); expect(res.applied).toBe(false); expect(res.skipped).toBe('within-tolerance'); expect(res.image).toBe(ok);
  });
  it('skips striped / patterned garments (chroma IQR ≥ 0.025) and returns the pixels unchanged', () => {
    const striped = new ImageData(40, 40), a = fromOklch(0.6, 0.02, 250), b = fromOklch(0.6, 0.16, 30);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) striped.data.set([...(Math.floor(x / 4) % 2 ? a : b), 255], (y * 40 + x) * 4);
    const stats = garmentStats(striped, all)!; expect(stats.chromaIQR).toBeGreaterThanOrEqual(CHROMA_IQR_LIMIT);
    const res = colourLock(striped, all, target); expect(res.applied).toBe(false); expect(res.skipped).toBe('patterned'); expect(res.image.data).toEqual(striped.data);
  });
  it('stays in gamut for a saturated target (no NaN, no wrap)', () => {
    const d = solid(40, 40, '#3b3b3b'), res = colourLock(d, all, { L: 0.3, C: 0.3, h: 145 });
    for (const v of res.image.data) expect(Number.isFinite(v)).toBe(true);
  });
});

describe('M2 · client, Mock Mode and chaining', () => {
  const { img, lab } = person(), garment = solid(30, 30, '#8a4f6d');
  it('Mock Mode is deterministic and offline when the worker URL is unset', async () => {
    const a = await tryOn({ person: img, garment, category: 'tops', personLabels: lab, workerUrl: null }), b = await tryOn({ person: img, garment, category: 'tops', personLabels: lab, workerUrl: null });
    expect(a.mode).toBe('mock'); expect(a.fallbackReason).toMatch(/Mock Mode/); expect(a.image.data).toEqual(b.image.data);
    expect(a.image.data).not.toEqual(img.data);
  });
  it('falls back to Mock Mode when the worker is unreachable or errors', async () => {
    const down = (async () => { throw new TypeError('network down'); }) as unknown as typeof fetch, bad = (async () => new Response('x', { status: 502 })) as unknown as typeof fetch;
    for (const f of [down, bad]) { const r = await tryOn({ person: img, garment, category: 'bottoms', personLabels: lab, workerUrl: 'https://example.invalid' }, f); expect(r.mode).toBe('mock'); expect(r.fallbackReason).toMatch(/unreachable/); }
  });
  it('rejects outerwear and any other category before any request', async () => {
    let called = false; const f = (async () => { called = true; return new Response(''); }) as unknown as typeof fetch;
    await expect(tryOn({ person: img, garment, category: 'outerwear' as never, personLabels: lab, workerUrl: 'https://x' }, f)).rejects.toThrow(/Invalid category/); expect(called).toBe(false);
  });
  it('plans bottoms first, then tops; a one-piece is a single step', () => {
    const p = (category: 'tops' | 'bottoms' | 'one-pieces') => ({ category, garment, target: { L: 0.5, C: 0.1, h: 10 } });
    expect(planSteps([p('tops'), p('bottoms')]).map((s) => s.category)).toEqual(['bottoms', 'tops']); expect(planSteps([p('tops'), p('one-pieces')]).map((s) => s.category)).toEqual(['one-pieces']);
  });
  it('2-step chain: face/hair are bit-identical, garments land on target colour, one step report per piece', async () => {
    const tTop = hexToOklch('#8a4f6d'), tBot = hexToOklch('#2f4a63'), segment = async (i: ImageData) => (i.width === W ? lab : null);
    const res = await tryOnOutfit(img, lab, [{ category: 'tops', garment, target: tTop }, { category: 'bottoms', garment: solid(30, 30, '#2f4a63'), target: tBot }], segment, null);
    expect(res.steps.map((s) => s.category)).toEqual(['bottoms', 'tops']); expect(res.steps.every((s) => s.mode === 'mock')).toBe(true);
    const pm = protectionMask(lab, W, H); let maxDiff = 0; for (let k = 0; k < W * H; k++) if (pm[k] === 1) for (let c = 0; c < 3; c++) maxDiff = Math.max(maxDiff, Math.abs(res.image.data[k * 4 + c] - img.data[k * 4 + c]));
    expect(maxDiff).toBe(0);
    expect(deltaEOk(garmentStats(res.image, res.garmentMasks[1])!, oklchToLab(tTop))).toBeLessThanOrEqual(0.015);
    expect(res.raw.length).toBe(2);
  });
});

describe('M2 · multi-angle turntable', () => {
  const f = [solid(20, 20, '#ff0000'), solid(20, 20, '#00ff00'), solid(20, 20, '#0000ff'), solid(20, 20, '#ffffff')];
  it('integer positions return that angle exactly; fractions blend neighbours', () => {
    expect(TURNTABLE_ORDER).toEqual(['left_45', 'front', 'right_45', 'full_body']);
    for (let i = 0; i < 4; i++) expect(turntableFrame(f, i)).toBe(f[i]);
    const mid = turntableFrame(f, 0.5); expect(mid.data[10 * 20 * 4 + 40]).toBeGreaterThan(100); expect(mid.data[10 * 20 * 4 + 40 + 1]).toBeGreaterThan(100);
    expect(turntableFrame(f, -3)).toBe(f[0]); expect(turntableFrame(f, 9)).toBe(f[3]);
  });
});
void mockTryOn;
