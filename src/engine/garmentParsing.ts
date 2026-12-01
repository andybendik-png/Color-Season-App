/**
 * Garment parsing: which pixels are which item of clothing (top, trousers, dress, ...), so the colour analysis can judge
 * ONE item at a time. Uses SegFormer-B2 "clothes" (18 classes, quantised ONNX, ~29 MB) run on-device with onnxruntime-web;
 * model + WASM are served from this app's origin. If it is not available the caller falls back to the MediaPipe mask.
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

type Session = { run: (f: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>; inputNames: string[]; outputNames: string[] };
type Ort = { InferenceSession: { create: (u: string, o: unknown) => Promise<Session> }; Tensor: new (t: string, d: Float32Array, dims: number[]) => unknown; env: { wasm: { wasmPaths: string | { wasm?: string; mjs?: string }; numThreads: number; proxy?: boolean } } };
let sessionPromise: Promise<{ ort: Ort; s: Session }> | null = null;

async function loadSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const base = import.meta.env.BASE_URL;
      const modelUrl = `${base}models/segformer_b2_clothes_q.onnx`;
      const head = await fetch(modelUrl, { method: 'HEAD' }).catch(() => null);
      if (!head || !head.ok) throw new Error('Garment model not available in this build.');
      const ort = (await import('onnxruntime-web/wasm')) as unknown as Ort;
      // Load the runtime's JS glue through a blob URL (works under Vite dev, which will not import public files as modules).
      const dir = new URL(`${base}ort-wasm/`, document.baseURI).href;
      const glue = await fetch(`${dir}ort-wasm-simd-threaded.mjs`).then((r) => { if (!r.ok) throw new Error('ORT runtime missing'); return r.text(); });
      ort.env.wasm.wasmPaths = { mjs: URL.createObjectURL(new Blob([glue], { type: 'text/javascript' })), wasm: `${dir}ort-wasm-simd-threaded.wasm` };
      ort.env.wasm.numThreads = 1; // no cross-origin isolation on static hosting
      const s = await ort.InferenceSession.create(modelUrl, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      return { ort, s };
    })();
    sessionPromise.catch(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

/** 18-class label per pixel of `canvas` (same size), or null if the model is unavailable. `size` = network input side (multiple of 32). */
export async function parseGarments(canvas: HTMLCanvasElement, size = 384): Promise<Uint8Array | null> {
  try {
    const { ort, s } = await loadSession();
    const t = document.createElement('canvas'); t.width = size; t.height = size;
    const g = t.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(canvas, 0, 0, size, size);
    const px = g.getImageData(0, 0, size, size).data, n = size * size, input = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) input[c * n + i] = (px[i * 4 + c] / 255 - MEAN[c]) / STD[c];
    const res = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, size, size]) });
    const logits = res[s.outputNames[0]], [, nc, lh, lw] = logits.dims, d = logits.data, W = canvas.width, H = canvas.height;
    const low = new Uint8Array(lh * lw);
    for (let i = 0; i < lh * lw; i++) { let b = 0, bv = -Infinity; for (let c = 0; c < nc; c++) { const v = d[c * lh * lw + i]; if (v > bv) { bv = v; b = c; } } low[i] = b; }
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) { const sy = Math.min(lh - 1, Math.floor((y / H) * lh)); for (let x = 0; x < W; x++) out[y * W + x] = low[sy * lw + Math.min(lw - 1, Math.floor((x / W) * lw))]; }
    return out;
  } catch (e) { console.warn('Garment parsing unavailable:', e); return null; }
}
