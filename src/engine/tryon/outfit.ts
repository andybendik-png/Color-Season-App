/** Two-step outfit chaining: bottoms on the base photo, then that result into tops, with the truth locks applied after EVERY step. */
import type { Oklch } from '../oklchSeasons';
import { CATEGORY_CLASSES, protectionMask, type TryOnCategory } from './labels';
import { tryOn, type TryOnResult } from './tryonClient';
import { colourLock, identityLock, type ColourLockResult } from './truthLocks';

export interface OutfitPiece { category: Extract<TryOnCategory, 'tops' | 'bottoms'> | 'one-pieces'; garment: ImageData; target: Oklch }
export interface StepReport { category: TryOnCategory; mode: TryOnResult['mode']; fallbackReason: string | null; lock: ColourLockResult }
export interface OutfitResult { image: ImageData; /** result before the Colour Lock (the raw model output after identity lock) so recolour / material can be toggled without re-calling the GPU */ raw: ImageData[]; steps: StepReport[]; garmentMasks: Float32Array[] }
export type Segmenter = (img: ImageData) => Promise<Uint8Array | null>;

/** The order matters: bottoms first, then tops. A one-piece replaces both and is a single step. */
export function planSteps(pieces: OutfitPiece[]): OutfitPiece[] {
  const one = pieces.find((p) => p.category === 'one-pieces'); if (one) return [one];
  return [...pieces].sort((a, b) => (a.category === 'bottoms' ? 0 : 1) - (b.category === 'bottoms' ? 0 : 1));
}

export async function tryOnOutfit(base: ImageData, baseLabels: Uint8Array, pieces: OutfitPiece[], segment: Segmenter, workerUrl?: string | null, fetcher?: typeof fetch): Promise<OutfitResult> {
  const protection = protectionMask(baseLabels, base.width, base.height); // always the ORIGINAL face ∪ hair
  let current = base, labels: Uint8Array | null = baseLabels; const raw: ImageData[] = [], steps: StepReport[] = [], masks: Float32Array[] = [];
  for (const piece of planSteps(pieces)) {
    const r = await tryOn({ person: current, garment: piece.garment, category: piece.category, personLabels: labels, workerUrl }, fetcher);
    const locked = identityLock(base, r.image, protection);              // truth lock 1: face + hair are bit-identical to the original
    const seg = await segment(locked);                                    // find the tried-on garment in the new render
    const mask = new Float32Array(locked.width * locked.height);
    if (seg) { for (const c of CATEGORY_CLASSES[piece.category]) for (let k = 0; k < mask.length; k++) if (seg[k] === c) mask[k] = 1; }
    else if (r.regionMask) for (let k = 0; k < mask.length; k++) mask[k] = r.regionMask[k];
    const lock = colourLock(locked, mask, piece.target);                  // truth lock 2: variance-gated OKLab colour lock
    raw.push(locked); masks.push(mask); steps.push({ category: piece.category, mode: r.mode, fallbackReason: r.fallbackReason, lock });
    current = identityLock(base, lock.image, protection); labels = seg ?? labels;
  }
  return { image: current, raw, steps, garmentMasks: masks };
}
