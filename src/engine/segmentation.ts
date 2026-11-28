/**
 * On-device person/clothes segmentation (MediaPipe selfie multiclass: 0 background, 1 hair, 2 body-skin,
 * 3 face-skin, 4 clothes, 5 other). Model + WASM are served from this app's origin, like the face model.
 * Used by the collage so recolouring stays inside the picked item's category (e.g. shirt != skin != background).
 */
type Seg = { segment: (img: HTMLCanvasElement) => { categoryMask?: { width: number; height: number; getAsUint8Array: () => Uint8Array; close?: () => void } } };
let segPromise: Promise<Seg> | null = null;

async function loadSegmenter(): Promise<Seg> {
  if (!segPromise) {
    segPromise = (async () => {
      const { ImageSegmenter, FilesetResolver } = await import('@mediapipe/tasks-vision');
      const base = import.meta.env.BASE_URL;
      const fileset = await FilesetResolver.forVisionTasks(`${base}mediapipe-wasm`);
      const modelUrl = `${base}models/selfie_multiclass.tflite`;
      const head = await fetch(modelUrl, { method: 'HEAD' }).catch(() => null);
      if (!head || !head.ok) throw new Error('Segmentation model not available in this build.');
      return (await ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' },
        runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: false,
      })) as unknown as Seg;
    })();
    segPromise.catch(() => { segPromise = null; });
  }
  return segPromise;
}

/** Category label per pixel of `canvas` (same size), or null if the model is unavailable. */
export async function segmentLabels(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  try {
    const seg = await loadSegmenter();
    const res = seg.segment(canvas);
    const m = res.categoryMask;
    if (!m) return null;
    const src = m.getAsUint8Array(), mw = m.width, mh = m.height, W = canvas.width, H = canvas.height;
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) { const sy = Math.min(mh - 1, Math.floor((y / H) * mh)); for (let x = 0; x < W; x++) out[y * W + x] = src[sy * mw + Math.min(mw - 1, Math.floor((x / W) * mw))]; }
    m.close?.();
    return out;
  } catch { return null; }
}
