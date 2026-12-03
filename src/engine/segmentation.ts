/**
 * Person/clothes labels in the "selfie" convention (0 background, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 accessories),
 * derived from the SegFormer garment parser (one model for the whole app; it was 0.78 vs 0.63 mIoU against the smaller model
 * on a 200-photo benchmark). Used by the collage and the saved-photo reader.
 */
import { parseGarments, selfieLabels } from './garmentParsing';

/** Category label per pixel of `canvas` (same size), or null if the model is unavailable. */
export async function segmentLabels(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  const p = await parseGarments(canvas, 512); // still images: the sharper input size
  return p ? selfieLabels(p) : null;
}
