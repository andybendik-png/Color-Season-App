/** 2.5D turntable: cross-dissolve between neighbouring angle renders with a small opposing parallax shift. Not a 3D reconstruction. */
import type { ViewId } from './twin';

export const TURNTABLE_ORDER: ViewId[] = ['left_45', 'front', 'right_45', 'full_body'];
export const TURNTABLE_LABELS = ['Left 45°', 'Front', 'Right 45°', 'Full body'];

/** t in [0, 3]: integer values return that angle's render exactly; fractions blend the two neighbours (smoothstep). */
export function turntableFrame(frames: ImageData[], t: number, parallaxPx = 6): ImageData {
  if (frames.length === 0) throw new Error('no frames');
  const T = Math.min(frames.length - 1, Math.max(0, t)), i = Math.floor(T), f = T - i;
  if (f < 1e-6 || i >= frames.length - 1) return frames[Math.min(i, frames.length - 1)];
  const a = frames[i], b = frames[i + 1], w = a.width, h = a.height, s = f * f * (3 - 2 * f), out = new ImageData(w, h);
  const sa = Math.round(-s * parallaxPx), sb = Math.round((1 - s) * parallaxPx);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const xa = Math.min(w - 1, Math.max(0, x - sa)), xb = Math.min(w - 1, Math.max(0, x - sb)), o = (y * w + x) * 4, pa = (y * w + xa) * 4, pb = (y * w + xb) * 4;
    for (let c = 0; c < 3; c++) out.data[o + c] = Math.round(a.data[pa + c] * (1 - s) + b.data[Math.min(pb + c, b.data.length - 1)] * s);
    out.data[o + 3] = 255;
  }
  return out;
}
