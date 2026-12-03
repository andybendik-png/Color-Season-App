import { conventionLabels, listGarments, parseGarments, pickGarment, garmentName } from './garmentParsing';
import { autoLightingGains, outfitSeason, type OutfitItem, type OutfitOptions, type OutfitSeason } from './outfitSeason';

/** Parser input side: 512 for still photos (0.81 vs 0.78 garment mIoU on a 200-photo benchmark), 384 live (about half the time). */
export const STILL_SIDE = 512, LIVE_SIDE = 384;
const THUMB = 72;
export interface Bounds { x0: number; y0: number; x1: number; y1: number }
/** `parse` = 18-class garment map, or null when the model is unavailable (then the circle alone is judged). */
export interface Frame { key: string; parse: Uint8Array | null; w: number; h: number; data: Uint8ClampedArray }
export interface OutfitCache { full: Frame | null; crop: Frame | null }

async function grab(source: CanvasImageSource, b: Bounds, key: string, side: number): Promise<Frame | null> {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const k = Math.min(1, side / Math.max(bw, bh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bw * k)); c.height = Math.max(1, Math.round(bh * k));
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(source, b.x0, b.y0, bw, bh, 0, 0, c.width, c.height);
  const parse = await parseGarments(c, side);
  return { key, parse, w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
}

/** The picked item on its own: pixels outside it transparent, cropped to its bounding box. */
function thumbnail(f: Frame, mask: Uint8Array, bb: { x0: number; y0: number; x1: number; y1: number }): string | undefined {
  try {
    const bw = bb.x1 - bb.x0, bh = bb.y1 - bb.y0, k = Math.min(1, THUMB / Math.max(bw, bh));
    const src = document.createElement('canvas'); src.width = bw; src.height = bh;
    const sg = src.getContext('2d'); if (!sg) return undefined;
    const img = sg.createImageData(bw, bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const i = ((y + bb.y0) * f.w + x + bb.x0), o = (y * bw + x) * 4;
      img.data[o] = f.data[i * 4]; img.data[o + 1] = f.data[i * 4 + 1]; img.data[o + 2] = f.data[i * 4 + 2]; img.data[o + 3] = mask[i] ? 255 : 0;
    }
    sg.putImageData(img, 0, 0);
    const out = document.createElement('canvas'); out.width = Math.max(1, Math.round(bw * k)); out.height = Math.max(1, Math.round(bh * k));
    out.getContext('2d')?.drawImage(src, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  } catch { return undefined; }
}

/**
 * Season of the garment under the circle. `bounds` is the visible area in source pixels (the zoomed-in view of a photo,
 * or what the camera stage shows): only that area is parsed and judged, so zooming to the upper body judges the top
 * (a hand on a sweater, or a T-shirt under a shirt, is never mixed in: each item is its own region).
 * Lighting is measured on the whole frame. For a still image pass `cache` and `key` so the pixels and parsing are reused.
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
  const side = useCache ? STILL_SIDE : LIVE_SIDE;
  let full = useCache && cache.full?.key === key ? cache.full : null;
  // Live frames (no cache): parse only what is visible, once — one model pass per frame instead of two.
  const liveCrop = !useCache && !isWhole ? await grab(source, b, key, side) : null;
  if (!full) { full = liveCrop ?? await grab(source, whole, key, side); if (useCache) cache.full = full; }
  if (!full) return null;
  let crop: Frame | null = full;
  if (!isWhole && !liveCrop) {
    const ck = `${key}|${b.x0.toFixed(1)},${b.y0.toFixed(1)},${b.x1.toFixed(1)},${b.y1.toFixed(1)}`;
    crop = useCache && cache.crop?.key === ck ? cache.crop : await grab(source, b, ck, side);
    if (useCache) cache.crop = crop;
  }
  if (o.cache) o.cache.current = cache;
  if (!crop) return null;

  const k = crop.w / (b.x1 - b.x0);
  const c = { cx: (circle.cx - b.x0) * k, cy: (circle.cy - b.y0) * k, r: Math.max(2, circle.r * k) };
  const fullLabels = full.parse ? conventionLabels(full.parse, full.w, full.h, null, 0) : null;
  const gains = opt.gains ?? (opt.auto !== false ? autoLightingGains(full.data, full.w, full.h, fullLabels) : undefined);
  const op = { ...opt, gains };

  if (!crop.parse) return outfitSeason(crop.data, crop.w, crop.h, null, c, op); // no model: judge the circle itself

  const { w, h, parse } = crop;
  const picked = pickGarment(parse, w, h, c);
  const res = outfitSeason(crop.data, w, h, conventionLabels(parse, w, h, picked), c, op);
  if (!res) return null;

  // Every item in the frame, each judged on its own; the one under the circle is the picked item.
  const items = listGarments(parse, w, h);
  const out: OutfitItem[] = [];
  let pickedItem = null as ReturnType<typeof listGarments>[number] | null, pickedHits = 0;
  for (const it of items.slice(0, 5)) {
    let hits = 0;
    for (let y = Math.max(0, Math.floor(c.cy - c.r)); y <= Math.min(h - 1, Math.ceil(c.cy + c.r)); y++)
      for (let x = Math.max(0, Math.floor(c.cx - c.r)); x <= Math.min(w - 1, Math.ceil(c.cx + c.r)); x++)
        if ((x - c.cx) ** 2 + (y - c.cy) ** 2 <= c.r * c.r && it.mask[y * w + x]) hits++;
    const isPicked = picked === it.cls && hits > pickedHits;
    if (isPicked) { pickedItem = it; pickedHits = hits; }
    const r = isPicked ? res : outfitSeason(crop.data, w, h, conventionLabels(parse, w, h, it.cls), { cx: it.seed.x, cy: it.seed.y, r: 3 }, op);
    if (r) out.push({ name: it.name, area: it.area, top: r.top.id, topName: r.top.name, share: r.top.share, hex: r.clusters[0]?.hex ?? '#000000', picked: false });
  }
  if (pickedItem) {
    const idx = items.slice(0, 5).indexOf(pickedItem);
    if (out[idx]) out[idx].picked = true;
    res.garment = { name: pickedItem.name, cropUrl: thumbnail(crop, pickedItem.mask, pickedItem.bbox) };
  } else if (picked !== null) res.garment = { name: garmentName(picked) };
  res.items = out;
  return res;
}
