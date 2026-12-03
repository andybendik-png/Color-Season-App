/** Main-thread client for the SegFormer worker. Resolves to a full-resolution 18-class label map, or null when the model is unavailable. */
let worker: Worker | null = null, seq = 0;
const waiting = new Map<number, (r: { low?: Uint8Array; lw?: number; lh?: number; error?: string }) => void>();

export function upsampleLabels(low: Uint8Array, lw: number, lh: number, W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) { const sy = Math.min(lh - 1, Math.floor((y / H) * lh)); for (let x = 0; x < W; x++) out[y * W + x] = low[sy * lw + Math.min(lw - 1, Math.floor((x / W) * lw))]; }
  return out;
}
export async function segmentImage(img: ImageData, size = 384): Promise<Uint8Array | null> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  try {
    if (!worker) {
      worker = new Worker(new URL('./segformer.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => { const f = waiting.get(e.data.id); if (f) { waiting.delete(e.data.id); f(e.data); } };
      worker.onerror = () => { for (const f of waiting.values()) f({ error: 'worker crashed' }); waiting.clear(); worker = null; };
    }
    const id = ++seq, copy = new Uint8ClampedArray(img.data);
    const r = await new Promise<{ low?: Uint8Array; lw?: number; lh?: number; error?: string }>((res) => {
      waiting.set(id, res);
      // Absolute base: with base './' a relative path would resolve against the worker's own /assets/ URL.
      worker!.postMessage({ id, base: new URL(import.meta.env.BASE_URL, document.baseURI).href, pixels: copy, w: img.width, h: img.height, size }, [copy.buffer]);
    });
    if (r.error || !r.low) { console.warn('SegFormer unavailable:', r.error); return null; }
    return upsampleLabels(r.low, r.lw!, r.lh!, img.width, img.height);
  } catch (e) { console.warn('SegFormer unavailable:', e); return null; }
}
