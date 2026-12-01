/**
 * Try-On client. With a reachable worker it POSTs /api/tryon; with no URL (or on any network/HTTP failure) it falls back to a deterministic,
 * offline Mock Mode so the whole studio works standalone. The mock is NOT a real try-on: it flat-fills the garment region with the garment's
 * colour plus a small fixed drift (so the truth locks have something to correct) and is labelled "mock" everywhere it is shown.
 */
import { CATEGORY_CLASSES, classMask, isCategory, type TryOnCategory } from './labels';
import { garmentStats } from './truthLocks';
import { enc, linRgb, lut, rgbToOklab, trimmedMedian } from '../strictRecolour';

export interface TryOnRequest { person: ImageData; garment: ImageData; category: TryOnCategory; personLabels: Uint8Array | null; workerUrl?: string | null; garmentMask?: ArrayLike<number> | null; timeoutMs?: number }
export interface TryOnResult { image: ImageData; mode: 'worker' | 'mock'; fallbackReason: string | null; regionMask: Uint8Array | null }

export const workerUrlFromEnv = (): string | null => { const v = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_TRYON_WORKER_URL; return v ? v : null; };

/** Deterministic PRNG so mock renders are byte-identical run to run. */
export function mulberry32(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function mockTryOn(req: TryOnRequest): TryOnResult {
  const { person, garment, category, personLabels } = req, n = person.width * person.height, out = new ImageData(new Uint8ClampedArray(person.data), person.width, person.height);
  const region = personLabels && personLabels.length === n ? classMask(personLabels, CATEGORY_CLASSES[category]) : null;
  const gs = garmentStats(garment, req.garmentMask ?? new Float32Array(garment.width * garment.height).fill(1));
  const rnd = mulberry32(0x5eed ^ n ^ category.length), drift = { a: (rnd() - 0.5) * 0.04, b: (rnd() - 0.5) * 0.04 }; // fixed per input: a "generative" colour error
  // global gentle tone shift (what a diffusion model does to untouched areas too): lets the identity lock prove it restores the face exactly
  for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) out.data[k * 4 + c] = Math.min(255, Math.round(out.data[k * 4 + c] * 0.985 + 1));
  if (region && gs) {
    const Ls: number[] = []; for (let k = 0; k < n; k++) if (region[k]) Ls.push(rgbToOklab(lut[person.data[k * 4]], lut[person.data[k * 4 + 1]], lut[person.data[k * 4 + 2]])[0]);
    const Lm = trimmedMedian(Ls, 0);
    for (let k = 0; k < n; k++) if (region[k]) {
      const o = rgbToOklab(lut[person.data[k * 4]], lut[person.data[k * 4 + 1]], lut[person.data[k * 4 + 2]]);
      // keep the person's shading (L relative to the region), take the garment's colour, add the drift
      const [r, g, b] = linRgb(Math.min(0.98, Math.max(0.05, gs.L + (o[0] - Lm) * 0.35)), gs.a + drift.a, gs.b + drift.b);
      out.data[k * 4] = enc(r); out.data[k * 4 + 1] = enc(g); out.data[k * 4 + 2] = enc(b);
    }
  }
  return { image: out, mode: 'mock', fallbackReason: null, regionMask: region };
}

const toBlob = (d: ImageData) => { const c = document.createElement('canvas'); c.width = d.width; c.height = d.height; c.getContext('2d')!.putImageData(d, 0, 0); return new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png')); };
async function fromBlob(b: Blob): Promise<ImageData> { const bmp = await createImageBitmap(b), c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(bmp, 0, 0); return g.getImageData(0, 0, c.width, c.height); }

export async function tryOn(req: TryOnRequest, fetcher: typeof fetch = fetch): Promise<TryOnResult> {
  if (!isCategory(req.category)) throw new Error(`Invalid category "${String(req.category)}": use tops, bottoms or one-pieces`);
  const url = req.workerUrl === undefined ? workerUrlFromEnv() : req.workerUrl;
  if (!url) return { ...mockTryOn(req), fallbackReason: 'Worker URL not set: offline Mock Mode' };
  try {
    const fd = new FormData(); fd.append('person_image', await toBlob(req.person), 'person.png'); fd.append('garment_image', await toBlob(req.garment), 'garment.png'); fd.append('category', req.category);
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), req.timeoutMs ?? 90000);
    const res = await fetcher(`${url.replace(/\/$/, '')}/api/tryon`, { method: 'POST', body: fd, signal: ctl.signal }).finally(() => clearTimeout(timer));
    if (!res.ok) throw new Error(`worker answered ${res.status}`);
    let image = await fromBlob(await res.blob());
    if (image.width !== req.person.width || image.height !== req.person.height) { // worker may resize: bring it back to the person's frame
      const c = document.createElement('canvas'); c.width = req.person.width; c.height = req.person.height; const s = document.createElement('canvas'); s.width = image.width; s.height = image.height;
      s.getContext('2d')!.putImageData(image, 0, 0); const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(s, 0, 0, c.width, c.height); image = g.getImageData(0, 0, c.width, c.height);
    }
    return { image, mode: 'worker', fallbackReason: null, regionMask: null };
  } catch (e) {
    return { ...mockTryOn(req), fallbackReason: `Worker unreachable (${(e as Error).message}): offline Mock Mode` };
  }
}
