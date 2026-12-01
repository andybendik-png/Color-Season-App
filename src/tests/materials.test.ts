import { describe, expect, it } from 'vitest';
import { SEASONS } from '../data/seasons';
import { SEASON_SPECS } from '../engine/oklchSeasons';
import { describeHex } from '../engine/colourConversion';
import { FINISH_OPTIONS, SEASON_MATERIALS, WEAVE_PROFILES, materialFor, prepareMaterialRecolour, seasonMaterials, syntheticCloth, type MaterialSpec, type WeaveProfile } from '../engine/materialSynth';
import { lut, medianOklchOf, rgbToOklab } from '../engine/strictRecolour';
import type { SubSeasonId } from '../data/types';

if (typeof (globalThis as { ImageData?: unknown }).ImageData === 'undefined') {
  (globalThis as unknown as { ImageData: unknown }).ImageData = class { data: Uint8ClampedArray; constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); } };
}
const ids = SEASONS.map((s) => s.id) as SubSeasonId[];
const W = 260, H = 347;

/** shaded cloth with folds on a (configurable) background; soft 2-px mask edge */
function scene(bg = 205) {
  const src = new ImageData(W, H), mask = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = y * W + x, ex = Math.min(x - 30, 230 - x), ey = Math.min(y - 20, 330 - y), e = Math.min(ex, ey), m = Math.max(0, Math.min(1, e / 2));
    const shade = 0.52 + 0.16 * Math.sin(x / 19 + 1.2 * Math.sin(y / 31)) + 0.08 * Math.sin(y / 17 + x / 40) + 0.015 * Math.sin(x * 2.1) * Math.cos(y * 1.7);
    const v = Math.round(255 * shade * 0.8);
    const val = m > 0 ? v : bg; src.data.set([val, val, Math.min(255, val + 12), 255], k * 4); mask[k] = m;
  }
  return { src, mask };
}
const Lgrid = (img: ImageData, mask: Float32Array, minW = 0.9) => { const o: number[] = []; for (let k = 0; k < mask.length; k++) if (mask[k] >= minW) o.push(rgbToOklab(lut[img.data[k * 4]], lut[img.data[k * 4 + 1]], lut[img.data[k * 4 + 2]])[0]); return o; };
const skewness = (v: number[]) => { const n = v.length, m = v.reduce((a, b) => a + b, 0) / n; let s2 = 0, s3 = 0; for (const x of v) { const d = x - m; s2 += d * d; s3 += d * d * d; } const sd = Math.sqrt(s2 / n); return sd < 1e-9 ? 0 : s3 / n / sd ** 3; };
const qtl = (v: number[], p: number) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.round(p * (s.length - 1)))]; };
/** variance of the 4-neighbour Laplacian of the 8-bit luma, only where the 3x3 neighbourhood is fully inside the mask */
function laplacianVar(img: ImageData, mask: Float32Array) {
  const Y = (k: number) => 0.299 * img.data[k * 4] + 0.587 * img.data[k * 4 + 1] + 0.114 * img.data[k * 4 + 2];
  const vals: number[] = [];
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) { const k = y * W + x; if (mask[k] < 1 || mask[k - 2] < 1 || mask[k + 2] < 1 || mask[k - 2 * W] < 1 || mask[k + 2 * W] < 1) continue; vals.push(Y(k - 1) + Y(k + 1) + Y(k - W) + Y(k + W) - 4 * Y(k)); }
  const m = vals.reduce((a, b) => a + b, 0) / vals.length; return vals.reduce((a, b) => a + (b - m) ** 2, 0) / vals.length;
}
const dEok = (med: { L: number; C: number; h: number }, hex: string) => { const t = describeHex(hex).oklab, r = (med.h * Math.PI) / 180; return Math.hypot(med.L - t.L, med.C * Math.cos(r) - t.a, med.C * Math.sin(r) - t.b); };

describe('material registry', () => {
  it('has 7 profiles with every field inside its documented range', () => {
    expect(WEAVE_PROFILES.length).toBe(7);
    for (const id of ids) {
      const all = [seasonMaterials(id).primary, ...seasonMaterials(id).secondary];
      for (const m of all) {
        expect(m.specularRoughness).toBeGreaterThanOrEqual(0.05); expect(m.specularRoughness).toBeLessThanOrEqual(0.95);
        expect(m.specularAmplitude).toBeGreaterThanOrEqual(0); expect(m.specularAmplitude).toBeLessThanOrEqual(0.35);
        expect(WEAVE_PROFILES).toContain(m.weaveProfile);
      }
    }
  });
  it('maps all 12 seasons to one primary and 2-3 secondary finishes inside the season roughness band', () => {
    for (const id of ids) {
      const plan = SEASON_MATERIALS[id], r = seasonMaterials(id);
      expect(plan.secondary.length, id).toBeGreaterThanOrEqual(2); expect(plan.secondary.length, id).toBeLessThanOrEqual(3);
      expect(r.primary.specularRoughness, id).toBeGreaterThanOrEqual(plan.roughnessBand[0]); expect(r.primary.specularRoughness, id).toBeLessThanOrEqual(plan.roughnessBand[1]);
    }
  });
  it('follows the brief for the key seasons', () => {
    const p = (id: SubSeasonId) => seasonMaterials(id).primary;
    expect(p('soft-summer').weaveProfile).toBe('heathered-jersey'); expect(p('soft-summer').heatherMix.enabled).toBe(true);
    expect(p('soft-summer').specularRoughness).toBeGreaterThanOrEqual(0.8); expect(p('soft-summer').specularRoughness).toBeLessThanOrEqual(0.92);
    expect(p('soft-autumn').weaveProfile).toBe('brushed-matte');
    expect(p('true-summer').specularRoughness).toBeGreaterThanOrEqual(0.68); expect(p('true-summer').specularRoughness).toBeLessThanOrEqual(0.82);
    for (const id of ['true-winter', 'deep-winter', 'bright-winter'] as const) { expect(p(id).specularRoughness).toBeGreaterThanOrEqual(0.15); expect(p(id).specularRoughness).toBeLessThanOrEqual(0.4); expect(p(id).heatherMix.enabled).toBe(false); }
    for (const id of ['true-autumn', 'deep-autumn'] as const) expect(p(id).specularAmplitude).toBeLessThanOrEqual(0.05);
  });
  it('choice resolution', () => {
    expect(materialFor('soft-summer', 'original')).toBeNull();
    expect(materialFor('soft-summer', 'auto')!.weaveProfile).toBe('heathered-jersey');
    expect(materialFor('soft-summer', 'smooth-satin')!.weaveProfile).toBe('smooth-satin');
    expect(FINISH_OPTIONS.slice(0, 2).map((o) => o.label)).toEqual(['Auto (Season Best)', 'Original Fabric']);
  });
});

describe('highlight shaping', () => {
  it('Bright Winter satin gives a more skewed histogram and higher peak-to-median than Soft Summer brushed matte on the same swatch', () => {
    const { src, mask } = scene(), hex = '#5b7fa8';
    const sat = prepareMaterialRecolour(src, mask, materialFor('bright-winter', 'auto')!).apply(hex).image;
    const mat = prepareMaterialRecolour(src, mask, materialFor('soft-summer', 'brushed-matte')!).apply(hex).image;
    const a = Lgrid(sat, mask), b = Lgrid(mat, mask);
    expect(skewness(a)).toBeGreaterThan(skewness(b));
    expect(qtl(a, 0.99) / qtl(a, 0.5)).toBeGreaterThan(qtl(b, 0.99) / qtl(b, 0.5));
  });
});

describe('colour fidelity', () => {
  const { src, mask } = scene();
  it('all 7 weave profiles keep the median within ΔE_OK 0.025 of the swatch and out of banned hue zones (all 12 seasons)', () => {
    for (const id of ids) {
      const spec = SEASON_SPECS[id], pal = SEASONS.find((s) => s.id === id)!.palette.map(([name, hex]) => ({ name, hex }));
      const picks = [0, Math.floor(pal.length / 3), Math.floor((2 * pal.length) / 3), pal.length - 1].map((i) => pal[i]);
      for (const prof of WEAVE_PROFILES) {
        const prep = prepareMaterialRecolour(src, mask, materialFor(id, prof as WeaveProfile)!);
        for (const p of picks) {
          const r = prep.apply(p.hex), med = medianOklchOf(r.image, mask);
          expect(dEok(med, p.hex), `${id} ${prof} ${p.name} ${p.hex}`).toBeLessThanOrEqual(0.025);
          for (const z of spec.bannedHueZones) {
            const a0 = z.hMin + 1.5, b0 = z.hMax - 1.5, inZ = (z.belowL === undefined || med.L < z.belowL) && (a0 <= b0 ? med.h >= a0 && med.h <= b0 : med.h >= a0 || med.h <= b0);
            const t = describeHex(p.hex).oklch;
            if (inZ && t.C <= z.maxAllowedC + 0.006) expect(med.C, `${id} ${prof} ${p.name} drifted into a banned zone`).toBeLessThanOrEqual(z.maxAllowedC + 0.006);
          }
        }
      }
    }
  }, 120000);
});

describe('texture integrity', () => {
  const { src, mask } = scene(), hex = '#6f8099';
  const lv = (p: WeaveProfile) => laplacianVar(prepareMaterialRecolour(src, mask, materialFor('true-winter', p)!).apply(hex).image, mask);
  it('slub linen, tweed twill and heathered jersey carry more fine relief than smooth satin', () => {
    const sat = lv('smooth-satin');
    for (const p of ['slub-linen', 'tweed-twill', 'heathered-jersey'] as const) expect(lv(p), p).toBeGreaterThan(sat * 1.15);
  });
  it('has no tile seams: neighbour differences at 16/32/64 px column boundaries are not larger than elsewhere', () => {
    for (const p of WEAVE_PROFILES) {
      const img = prepareMaterialRecolour(src, mask, materialFor('true-autumn', p)!).apply('#8a6a4a').image;
      let onSum = 0, onN = 0, offSum = 0, offN = 0;
      for (let y = 40; y < 300; y++) for (let x = 40; x < 220; x++) {
        const k = y * W + x, dlt = Math.abs(img.data[k * 4 + 1] - img.data[(k - 1) * 4 + 1]);
        if (x % 16 === 0 || x % 32 === 0 || x % 64 === 0) { onSum += dlt; onN++; } else { offSum += dlt; offN++; }
      }
      expect(onSum / onN, p).toBeLessThanOrEqual((offSum / offN) * 1.15 + 0.05);
    }
  });
  it('never touches pixels outside the mask and does not bleed the background into the garment', () => {
    for (const p of WEAVE_PROFILES) {
      const a = scene(10), b = scene(250), prepA = prepareMaterialRecolour(a.src, a.mask, materialFor('soft-summer', p)!), prepB = prepareMaterialRecolour(b.src, b.mask, materialFor('soft-summer', p)!);
      const ra = prepA.apply('#7d8fa6').image, rb = prepB.apply('#7d8fa6').image;
      let maxIn = 0;
      for (let k = 0; k < W * H; k++) {
        if (a.mask[k] === 0) for (let c = 0; c < 4; c++) expect(ra.data[k * 4 + c], `${p} outside px ${k}`).toBe(a.src.data[k * 4 + c]);
        else if (a.mask[k] >= 0.999) for (let c = 0; c < 3; c++) maxIn = Math.max(maxIn, Math.abs(ra.data[k * 4 + c] - rb.data[k * 4 + c]));
      }
      expect(maxIn, `${p} background bleed`).toBeLessThanOrEqual(2);
    }
  });
});

describe('performance', () => {
  it('prepares the field and renders a 30-swatch grid in under 1.5 s', () => {
    const { src, mask } = scene(), spec: MaterialSpec = materialFor('soft-summer', 'auto')!;
    const hexes = Array.from({ length: 30 }, (_, i) => '#' + [0x40 + i * 4, 0x5c + i * 3, 0x80 + i * 2].map((v) => v.toString(16).padStart(2, '0')).join(''));
    const t0 = performance.now();
    const prep = prepareMaterialRecolour(src, mask, spec);
    for (const h of hexes) prep.apply(h);
    const ms = performance.now() - t0;
    expect(ms, `${ms.toFixed(0)} ms`).toBeLessThan(1500);
  });
  it('synthetic cloth works for swatch-only grids', () => {
    const c = syntheticCloth(120, 160), r = prepareMaterialRecolour(c.image, c.mask, materialFor('bright-winter', 'auto')!).apply('#c0183c');
    expect(dEok(medianOklchOf(r.image, c.mask), '#c0183c')).toBeLessThanOrEqual(0.025);
  });
});
