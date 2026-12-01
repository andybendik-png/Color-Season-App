/**
 * mattmdjaga/segformer_b2_clothes label map (18 classes) and the mask helpers the try-on studio is built on.
 * Pure functions on a label map: unit-tested without the model.
 */
export const SEG = { BG: 0, HAT: 1, HAIR: 2, SUNGLASSES: 3, UPPER: 4, SKIRT: 5, PANTS: 6, DRESS: 7, BELT: 8, LSHOE: 9, RSHOE: 10,
  FACE: 11, LLEG: 12, RLEG: 13, LARM: 14, RARM: 15, BAG: 16, SCARF: 17 } as const;
export const SEG_NAMES = ['background', 'hat', 'hair', 'sunglasses', 'upper_clothes', 'skirt', 'pants', 'dress', 'belt', 'left_shoe', 'right_shoe',
  'face', 'left_leg', 'right_leg', 'left_arm', 'right_arm', 'bag', 'scarf'] as const;

export type TryOnCategory = 'tops' | 'bottoms' | 'one-pieces';
export const CATEGORIES: readonly TryOnCategory[] = ['tops', 'bottoms', 'one-pieces'];
export const isCategory = (v: unknown): v is TryOnCategory => typeof v === 'string' && (CATEGORIES as readonly string[]).includes(v);
/** Which SegFormer classes make up a try-on category. */
export const CATEGORY_CLASSES: Record<TryOnCategory, number[]> = { tops: [SEG.UPPER], bottoms: [SEG.SKIRT, SEG.PANTS], 'one-pieces': [SEG.DRESS] };

/** The six classes the studio extracts, by name. */
export const STUDIO_CLASSES = { hair: SEG.HAIR, upper_clothes: SEG.UPPER, skirt: SEG.SKIRT, pants: SEG.PANTS, dress: SEG.DRESS, face: SEG.FACE } as const;
export type StudioMaskName = keyof typeof STUDIO_CLASSES;

export function classMask(labels: Uint8Array, classes: readonly number[]): Uint8Array {
  const set = new Set(classes), out = new Uint8Array(labels.length);
  for (let k = 0; k < labels.length; k++) if (set.has(labels[k])) out[k] = 1;
  return out;
}
/** Binary masks for hair / upper_clothes / skirt / pants / dress / face. */
export function extractStudioMasks(labels: Uint8Array): Record<StudioMaskName, Uint8Array> {
  const o = {} as Record<StudioMaskName, Uint8Array>;
  for (const k of Object.keys(STUDIO_CLASSES) as StudioMaskName[]) o[k] = classMask(labels, [STUDIO_CLASSES[k]]);
  return o;
}
export const maskArea = (m: ArrayLike<number>) => { let n = 0; for (let k = 0; k < m.length; k++) if (m[k]) n++; return n; };

/**
 * Face + Hair Protection Mask, feathered, 0..1. Strictly `face ∪ hair` (SegFormer has no neck class and arms/legs/clothes are never
 * included), and the feather never grows downward past the chin line, so a VTON collar or neckline is never clipped by the lock.
 */
export function protectionMask(labels: Uint8Array, w: number, h: number, featherPx = 3): Float32Array {
  const core = new Uint8Array(w * h);
  let chin = -1;
  for (let k = 0; k < core.length; k++) { const c = labels[k]; if (c === SEG.FACE || c === SEG.HAIR) core[k] = 1; if (c === SEG.FACE) chin = Math.max(chin, Math.floor(k / w)); }
  const out = new Float32Array(w * h);
  for (let k = 0; k < out.length; k++) out[k] = core[k];
  if (featherPx <= 0) return out;
  // distance-based feather outside the core (two-pass chamfer), limited to background / hair-adjacent pixels above the chin
  const INF = 1e9, d = new Float32Array(w * h);
  for (let k = 0; k < d.length; k++) d[k] = core[k] ? 0 : INF;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const k = y * w + x; let v = d[k]; if (x > 0) v = Math.min(v, d[k - 1] + 1); if (y > 0) { v = Math.min(v, d[k - w] + 1); if (x > 0) v = Math.min(v, d[k - w - 1] + 1.414); if (x < w - 1) v = Math.min(v, d[k - w + 1] + 1.414); } d[k] = v; }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const k = y * w + x; let v = d[k]; if (x < w - 1) v = Math.min(v, d[k + 1] + 1); if (y < h - 1) { v = Math.min(v, d[k + w] + 1); if (x < w - 1) v = Math.min(v, d[k + w + 1] + 1.414); if (x > 0) v = Math.min(v, d[k + w - 1] + 1.414); } d[k] = v; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x;
    if (core[k] || d[k] >= featherPx) continue;
    const c = labels[k];
    // never feather onto clothing, skin below the face, or anything under the chin line (neck / collar zone)
    if (c === SEG.UPPER || c === SEG.DRESS || c === SEG.SCARF || c === SEG.LARM || c === SEG.RARM || c === SEG.LLEG || c === SEG.RLEG) continue;
    if (chin >= 0 && y > chin) continue;
    const t = 1 - d[k] / featherPx;
    out[k] = t * t * (3 - 2 * t) * 0.9;
  }
  return out;
}
