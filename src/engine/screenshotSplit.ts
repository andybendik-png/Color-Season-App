/**
 * Split a long shop-page screenshot into product pictures.
 * Works on a down-scaled RGBA copy: finds the page background, then the product columns (vertical gutters),
 * then in each column the picture blocks (horizontal gaps). Small blocks (title / price lines) are dropped.
 */
export interface TileBox { x: number; y: number; w: number; h: number } // in the analysed image's pixels
export interface SplitOptions {
  /** Fixed number of columns (equal split) instead of auto-detecting them. */
  columns?: number;
  /** Whitespace taller than this fraction of the column width separates two products. Default 0.06. */
  gap?: number;
}

const runs = (active: boolean[], minGap: number): [number, number][] => {
  const out: [number, number][] = []; let s = -1, last = -1;
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    if (s < 0) { s = i; last = i; } else if (i - last - 1 >= minGap) { out.push([s, last]); s = i; last = i; } else last = i;
  }
  if (s >= 0) out.push([s, last]);
  return out;
};

export function splitScreenshot(data: Uint8ClampedArray, W: number, H: number, opt: SplitOptions = {}): TileBox[] {
  // Page background = the most common coarse colour.
  const hist = new Map<number, [number, number, number, number]>();
  for (let i = 0; i < W * H * 4; i += 4) {
    const k = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    const e = hist.get(k) ?? [0, 0, 0, 0]; e[0]++; e[1] += data[i]; e[2] += data[i + 1]; e[3] += data[i + 2]; hist.set(k, e);
  }
  let best: [number, number, number, number] = [1, 255, 255, 255];
  for (const e of hist.values()) if (e[0] > best[0]) best = e;
  const bg = [best[1] / best[0], best[2] / best[0], best[3] / best[0]];
  const ink = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) {
    const i = p * 4;
    ink[p] = Math.hypot(data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2]) > 26 ? 1 : 0;
  }

  // Columns.
  let cols: [number, number][];
  if (opt.columns && opt.columns > 0) {
    const n = Math.floor(opt.columns), cw = W / n;
    cols = Array.from({ length: n }, (_, c) => [Math.round(c * cw), Math.round((c + 1) * cw) - 1] as [number, number]);
  } else {
    const colAct: boolean[] = new Array(W).fill(false);
    for (let x = 0; x < W; x++) { let n = 0; for (let y = 0; y < H; y++) n += ink[y * W + x]; colAct[x] = n > H * 0.01; }
    cols = runs(colAct, Math.max(2, Math.round(W * 0.012))).filter(([a, b]) => b - a + 1 >= W * 0.08);
    if (cols.length > 1) { // drop side panels whose width does not look like a product column
      const ws = cols.map(([a, b]) => b - a + 1).sort((p, q) => p - q), med = ws[ws.length >> 1];
      cols = cols.filter(([a, b]) => { const w = b - a + 1; return w >= med * 0.7 && w <= med * 1.4; });
    }
  }

  const gapFrac = opt.gap ?? 0.06;
  const boxes: TileBox[] = [];
  for (const [x0, x1] of cols) {
    const cw = x1 - x0 + 1;
    const rowAct: boolean[] = new Array(H).fill(false);
    for (let y = 0; y < H; y++) { let n = 0; for (let x = x0; x <= x1; x++) n += ink[y * W + x]; rowAct[y] = n > cw * 0.012; }
    const segs = runs(rowAct, 1).map(([a, b]) => ({ a, b }));
    // Merge pieces of one picture (white backdrop inside a photo splits it), but never text lines.
    const minGap = Math.max(1, Math.round(cw * gapFrac)), joinGap = cw * 0.2;
    const blocks: { a: number; b: number }[] = [];
    for (const s of segs) {
      const h = s.b - s.a + 1, last = blocks[blocks.length - 1];
      if (last && s.a - last.b - 1 < minGap) { last.b = s.b; continue; }
      if (last && h >= cw * 0.12 && s.a - last.b - 1 < joinGap && (s.b - last.a + 1) <= cw * 1.8) { last.b = s.b; continue; }
      blocks.push({ ...s });
    }
    for (const b of blocks) {
      const h = b.b - b.a + 1;
      if (h < cw * 0.55) continue; // title / price / badge line, not a picture
      boxes.push({ x: x0, y: b.a, w: cw, h });
    }
  }
  return boxes.sort((p, q) => p.y - q.y || p.x - q.x);
}
