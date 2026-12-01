import { segmentLabels } from './segmentation';
import { autoLightingGains, outfitSeason, type OutfitOptions, type OutfitSeason } from './outfitSeason';

const MAX_SIDE = 256;
export interface Bounds { x0: number; y0: number; x1: number; y1: number }
export interface Frame { key: string; labels: Uint8Array | null; w: number; h: number; data: Uint8ClampedArray }
export interface OutfitCache { full: Frame | null; crop: Frame | null }

async function grab(source: CanvasImageSource, b: Bounds, key: string): Promise<Frame | null> {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const k = Math.min(1, MAX_SIDE / Math.max(bw, bh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bw * k)); c.height = Math.max(1, Math.round(bh * k));
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(source, b.x0, b.y0, bw, bh, 0, 0, c.width, c.height);
  const labels = await segmentLabels(c);
  return { key, labels, w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
}

/**
 * Season of the garment under the circle. `bounds` is the visible area in source pixels (the zoomed-in view of a photo,
 * or what the camera stage shows): only that area is segmented and judged, so zooming to the upper body judges the shirt
 * (and a T-shirt showing under it, by area) and ignores the rest of the person. Lighting is measured on the whole frame.
 * For a still image pass `cache` and `key` so the pixels, mask and lighting are reused while the circle moves.
 */
export async function outfitFromSource(
  source: HTMLVideoElement | HTMLCanvasElement, sw: number, sh: number, circle: { cx: number; cy: number; r: number },
  opt: OutfitOptions, o: { bounds?: Bounds; cache?: { current: OutfitCache | null }; key?: string } = {},
): Promise<OutfitSeason | null> {
  const whole: Bounds = { x0: 0, y0: 0, x1: sw, y1: sh };
  const b: Bounds = o.bounds ? { x0: Math.max(0, o.bounds.x0), y0: Math.max(0, o.bounds.y0), x1: Math.min(sw, o.bounds.x1), y1: Math.min(sh, o.bounds.y1) } : whole;
  if (b.x1 - b.x0 < 8 || b.y1 - b.y0 < 8) return null;
  const isWhole = b.x0 <= 0 && b.y0 <= 0 && b.x1 >= sw && b.y1 >= sh;
  const cache = o.cache?.current ?? { full: null, crop: null };
  const key = o.key ?? '';
  const useCache = !!o.cache && !!o.key;
  let full = useCache && cache.full?.key === key ? cache.full : null;
  if (!full) { full = await grab(source, whole, key); if (useCache) cache.full = full; }
  if (!full) return null;
  let crop: Frame | null = full;
  if (!isWhole) {
    const ck = `${key}|${b.x0.toFixed(1)},${b.y0.toFixed(1)},${b.x1.toFixed(1)},${b.y1.toFixed(1)}`;
    crop = useCache && cache.crop?.key === ck ? cache.crop : await grab(source, b, ck);
    if (useCache) cache.crop = crop;
  }
  if (o.cache) o.cache.current = cache;
  if (!crop) return null;
  const k = crop.w / (b.x1 - b.x0);
  const gains = opt.gains ?? (opt.auto !== false ? autoLightingGains(full.data, full.w, full.h, full.labels) : undefined);
  return outfitSeason(crop.data, crop.w, crop.h, crop.labels, { cx: (circle.cx - b.x0) * k, cy: (circle.cy - b.y0) * k, r: Math.max(2, circle.r * k) }, { ...opt, gains });
}
