import { segmentLabels } from './segmentation';

const hex2 = (v: number) => Math.round(v).toString(16).padStart(2, '0');
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

/**
 * Dominant garment colour from RGBA pixel data. With a clothes mask (segmentation label 4 == clothes) it uses
 * those pixels; otherwise the centre of the picture minus background-like pixels (flat-lay / ghost-mannequin shots).
 * Shadow and highlight tails are trimmed, then the per-channel median is taken.
 */
export function garmentHexFromPixels(data: Uint8ClampedArray, w: number, h: number, labels: Uint8Array | null): string {
  const px: number[] = [];
  const lum = (i: number) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  if (labels) {
    for (let k = 0; k < w * h; k++) if (labels[k] === 4 && data[k * 4 + 3] > 200) px.push(k * 4);
  }
  if (px.length < w * h * 0.03) {
    px.length = 0;
    const corner = [0, w - 1, (h - 1) * w, h * w - 1].map((k) => k * 4);
    const bg = [0, 1, 2].map((c) => corner.reduce((s, i) => s + data[i + c], 0) / 4);
    const all: number[] = [], kept: number[] = [];
    for (let y = Math.floor(h * 0.2); y < Math.floor(h * 0.8); y++) for (let x = Math.floor(w * 0.25); x < Math.floor(w * 0.75); x++) {
      const i = (y * w + x) * 4; if (data[i + 3] < 200) continue;
      all.push(i);
      if (Math.hypot(data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2]) > 28) kept.push(i);
    }
    px.push(...(kept.length >= 20 ? kept : all));
  }
  if (!px.length) return '#808080';
  px.sort((a, b) => lum(a) - lum(b));
  const lo = Math.floor(px.length * 0.1), hi = Math.max(lo + 1, Math.ceil(px.length * 0.9));
  const use = px.slice(lo, hi);
  return '#' + [0, 1, 2].map((c) => hex2(median(use.map((i) => data[i + c])))).join('').toUpperCase();
}

/** Garment colour from an image URL / data URL. Runs the clothes segmentation when the model is available. */
export async function garmentHex(src: string, maxSide = 256): Promise<string> {
  const img = new Image(); img.src = src; await img.decode();
  const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext('2d', { willReadFrequently: true })!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  const labels = await segmentLabels(c);
  return garmentHexFromPixels(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, labels);
}
