import { segmentImage } from './tryon/segformerClient';
/**
 * Garment parsing: which pixels are which item of clothing (top, trousers, dress, ...), so the colour analysis can judge
 * ONE item at a time. Uses SegFormer-B2 "clothes" (18 classes, quantised ONNX, ~29 MB) run on-device with onnxruntime-web;
 * model + WASM are served from this app's origin and run in a Web Worker (see tryon/segformerClient).
 *
 * The pure helpers (pickGarment, listGarments) work on any 18-class label map and are unit-tested without the model.
 */
export const PARSE = { BG: 0, HAT: 1, HAIR: 2, SUNGLASSES: 3, UPPER: 4, SKIRT: 5, PANTS: 6, DRESS: 7, BELT: 8, LSHOE: 9, RSHOE: 10,
  FACE: 11, LLEG: 12, RLEG: 13, LARM: 14, RARM: 15, BAG: 16, SCARF: 17 } as const;
const SKIN = new Set<number>([PARSE.FACE, PARSE.LLEG, PARSE.RLEG, PARSE.LARM, PARSE.RARM]);
/** Items we analyse (clothing and accessories that have a colour of their own). Both shoes count as one item class. */
const GARMENT = new Set<number>([PARSE.HAT, PARSE.UPPER, PARSE.SKIRT, PARSE.PANTS, PARSE.DRESS, PARSE.BELT, PARSE.LSHOE, PARSE.RSHOE, PARSE.BAG, PARSE.SCARF]);
const NAMES: Record<number, string> = { 1: 'Hat', 4: 'Top', 5: 'Skirt', 6: 'Trousers', 7: 'Dress', 8: 'Belt', 9: 'Shoes', 10: 'Shoes', 16: 'Bag', 17: 'Scarf' };
const group = (c: number) => (c === PARSE.RSHOE ? PARSE.LSHOE : c); // left/right shoe = one item class
export const garmentName = (cls: number) => NAMES[cls] ?? 'Garment';
export const isGarmentClass = (c: number) => GARMENT.has(c);

/** The label convention outfitSeason() reads: 0 background, 1 hair, 3 skin, 4 = the picked item, 5 = other clothes. */
export function conventionLabels(parse: Uint8Array, w: number, h: number, picked: number | null, erode = 1): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let k = 0; k < out.length; k++) {
    const c = parse[k];
    out[k] = GARMENT.has(c) ? (picked === null || group(c) === picked ? 4 : 5) : c === PARSE.HAIR || c === PARSE.HAT ? 1 : SKIN.has(c) ? 3 : 0;
  }
  if (picked !== null && erode > 0) {
    // Edge pixels blend with skin / background / other clothes: take them out of the picked item.
    let cur = out;
    for (let e = 0; e < erode; e++) {
      const nxt = cur.slice();
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const k = y * w + x;
        if (cur[k] !== 4) continue;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || cur[k - 1] !== 4 || cur[k + 1] !== 4 || cur[k - w] !== 4 || cur[k + w] !== 4) nxt[k] = 5;
      }
      cur = nxt;
    }
    return cur;
  }
  return out;
}

/** The item under the circle: the garment class covering most of it (needs at least a quarter of the circle). */
export function pickGarment(parse: Uint8Array, w: number, h: number, circle: { cx: number; cy: number; r: number }): number | null {
  const count = new Map<number, number>();
  const r2 = circle.r * circle.r;
  for (let y = Math.max(0, Math.floor(circle.cy - circle.r)); y <= Math.min(h - 1, Math.ceil(circle.cy + circle.r)); y++)
    for (let x = Math.max(0, Math.floor(circle.cx - circle.r)); x <= Math.min(w - 1, Math.ceil(circle.cx + circle.r)); x++) {
      if ((x - circle.cx) ** 2 + (y - circle.cy) ** 2 > r2) continue;
      const c = parse[y * w + x];
      if (GARMENT.has(c)) count.set(group(c), (count.get(group(c)) ?? 0) + 1);
    }
  let best: number | null = null, n = 0;
  for (const [c, v] of count) if (v > n) { best = c; n = v; }
  return best !== null && n >= Math.max(3, Math.PI * r2 * 0.25) ? best : null;
}

export interface GarmentItem { cls: number; name: string; area: number; bbox: { x0: number; y0: number; x1: number; y1: number }; seed: { x: number; y: number }; mask: Uint8Array }

/** Every item in the frame (connected region per class, at least `minArea` of the frame), largest first. */
export function listGarments(parse: Uint8Array, w: number, h: number, minArea = 0.02): GarmentItem[] {
  const seen = new Uint8Array(w * h), items: GarmentItem[] = [];
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || !GARMENT.has(parse[s])) continue;
    const cls = group(parse[s]), comp: number[] = [s];
    seen[s] = 1;
    for (let qi = 0; qi < comp.length; qi++) {
      const k = comp[qi], x = k % w, y = (k - x) / w;
      for (const n of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1])
        if (n >= 0 && !seen[n] && GARMENT.has(parse[n]) && group(parse[n]) === cls) { seen[n] = 1; comp.push(n); }
    }
    if (comp.length < w * h * minArea) continue;
    const mask = new Uint8Array(w * h);
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (const k of comp) { mask[k] = 1; const x = k % w, y = (k - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    // Seed = the most interior pixel (so a tiny circle there is fully inside the item).
    let seed = comp[0], bestD = -1;
    for (const k of comp) {
      const x = k % w, y = (k - x) / w;
      let d = 0;
      while (d < 12 && x - d - 1 >= 0 && x + d + 1 < w && y - d - 1 >= 0 && y + d + 1 < h && mask[k - d - 1] && mask[k + d + 1] && mask[k - (d + 1) * w] && mask[k + (d + 1) * w]) d++;
      if (d > bestD) { bestD = d; seed = k; }
    }
    items.push({ cls, name: garmentName(cls), area: comp.length / (w * h), bbox: { x0, y0, x1: x1 + 1, y1: y1 + 1 }, seed: { x: seed % w, y: Math.floor(seed / w) }, mask });
  }
  return items.sort((a, b) => b.area - a.area || a.cls - b.cls);
}

/**
 * 18-class label per pixel of `canvas` (same size), or null if the model is unavailable. `size` = network input side (multiple of 32).
 * Runs in the shared SegFormer Web Worker (one model session for the whole app, cached in IndexedDB), so the UI never blocks.
 */
export async function parseGarments(canvas: HTMLCanvasElement, size = 384): Promise<Uint8Array | null> {
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  return segmentImage(g.getImageData(0, 0, canvas.width, canvas.height), size);
}

/** Download + compile the model in the background so the first reading is fast. Safe to call many times. */
export function warmGarmentModel() {
  try { const c = new ImageData(32, 32); void segmentImage(c, 32); } catch { /* no worker support */ }
}

/** Selfie-style labels (0 background, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 accessories) from a garment map. */
export function selfieLabels(parse: Uint8Array): Uint8Array {
  const out = new Uint8Array(parse.length);
  for (let k = 0; k < parse.length; k++) {
    const c = parse[k];
    out[k] = c === PARSE.HAIR ? 1 : c === PARSE.FACE ? 3 : SKIN.has(c) ? 2 : c === PARSE.HAT || c === PARSE.SUNGLASSES || c === PARSE.BAG ? 5 : GARMENT.has(c) ? 4 : 0;
  }
  return out;
}
