import { segmentLabels } from './segmentation';
import { outfitSeason, type OutfitOptions, type OutfitSeason } from './outfitSeason';

const MAX_SIDE = 256;
export interface OutfitCache { key: string; labels: Uint8Array | null; w: number; h: number; data: Uint8ClampedArray }

/**
 * Whole-outfit season from a frame. `source` is the video or canvas, `circle` is in source pixels.
 * The frame is downscaled; the clothes mask comes from the on-device segmenter (null if unavailable -> circle only).
 * Pass the same `cache` object and a `key` for a still image to reuse the pixels and mask while the circle moves.
 */
export async function outfitFromSource(
  source: HTMLVideoElement | HTMLCanvasElement, sw: number, sh: number, circle: { cx: number; cy: number; r: number },
  opt: OutfitOptions, cache?: { current: OutfitCache | null }, key?: string,
): Promise<OutfitSeason | null> {
  const k = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  let frame = cache?.current && key && cache.current.key === key ? cache.current : null;
  if (!frame) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(source, 0, 0, c.width, c.height);
    const labels = await segmentLabels(c);
    frame = { key: key ?? '', labels, w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
    if (cache && key) cache.current = frame;
  }
  return outfitSeason(frame.data, frame.w, frame.h, frame.labels, { cx: circle.cx * k, cy: circle.cy * k, r: Math.max(2, circle.r * k) }, opt);
}
