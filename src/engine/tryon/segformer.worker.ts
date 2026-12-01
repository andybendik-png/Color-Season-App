/// <reference lib="webworker" />
/** Web Worker: SegFormer-B2 clothes (18 classes) on ONNX Runtime Web. The model bytes are cached in IndexedDB after the first download. */
import { cachedModel } from '../../storage/wardrobe';

type Session = { run: (f: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>; inputNames: string[]; outputNames: string[] };
type Ort = { InferenceSession: { create: (u: ArrayBuffer | string, o: unknown) => Promise<Session> }; Tensor: new (t: string, d: Float32Array, dims: number[]) => unknown; env: { wasm: { wasmPaths: unknown; numThreads: number } } };
const MODEL_VERSION = 'segformer_b2_clothes_q@1';
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
let ready: Promise<{ ort: Ort; s: Session }> | null = null;

function load(base: string) {
  return (ready ??= (async () => {
    const root = new URL(base, self.location.href).href;
    const bytes = await cachedModel('segformer_b2_clothes', MODEL_VERSION, `${root}models/segformer_b2_clothes_q.onnx`);
    const ort = (await import('onnxruntime-web/wasm')) as unknown as Ort;
    const dir = `${root}ort-wasm/`;
    const glue = await fetch(`${dir}ort-wasm-simd-threaded.mjs`).then((r) => { if (!r.ok) throw new Error('ORT runtime missing'); return r.text(); });
    ort.env.wasm.wasmPaths = { mjs: URL.createObjectURL(new Blob([glue], { type: 'text/javascript' })), wasm: `${dir}ort-wasm-simd-threaded.wasm` };
    ort.env.wasm.numThreads = 1;
    const s = await ort.InferenceSession.create(new Uint8Array(bytes) as unknown as ArrayBuffer, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    return { ort, s };
  })().catch((e) => { ready = null; throw e; }));
}

self.onmessage = async (ev: MessageEvent<{ id: number; base: string; pixels: Uint8ClampedArray; w: number; h: number; size: number }>) => {
  const { id, base, pixels, w, h, size } = ev.data;
  try {
    const { ort, s } = await load(base);
    // resize on the worker with OffscreenCanvas
    const src = new OffscreenCanvas(w, h); src.getContext('2d')!.putImageData(new ImageData(pixels as unknown as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
    const t = new OffscreenCanvas(size, size), g = t.getContext('2d', { willReadFrequently: true })!; g.drawImage(src, 0, 0, size, size);
    const px = g.getImageData(0, 0, size, size).data, n = size * size, input = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) input[c * n + i] = (px[i * 4 + c] / 255 - MEAN[c]) / STD[c];
    const res = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, size, size]) });
    const lg = res[s.outputNames[0]], [, nc, lh, lw] = lg.dims, d = lg.data, low = new Uint8Array(lh * lw);
    for (let i = 0; i < lh * lw; i++) { let b = 0, bv = -Infinity; for (let c = 0; c < nc; c++) { const v = d[c * lh * lw + i]; if (v > bv) { bv = v; b = c; } } low[i] = b; }
    (self as unknown as Worker).postMessage({ id, low, lw, lh });
  } catch (e) { (self as unknown as Worker).postMessage({ id, error: String((e as Error)?.message ?? e) }); }
};
