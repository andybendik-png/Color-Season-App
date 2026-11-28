import { analyseHex } from './seasonalMatching';
import type { SavedSample } from '../storage/colourHistory';

/** Everything on a saved sample that is derived from its colour reading. */
export function sampleFields(rawHex: string, correctedHex: string, used: 'corrected' | 'raw', profile: SavedSample['profile']) {
  const hex = used === 'raw' ? rawHex : correctedHex;
  const a = analyseHex(hex);
  const d = a.colour;
  return {
    basis: used, rawHex, correctedHex, hex, rgb: d.rgb, lab: d.lab, oklch: d.oklch,
    softSummerMatch: a.primary.result.match, softSummerIndex: a.primary.result.similarityIndex, clothing: a.primary.clothing,
    bestSeason: a.best.season.id, bestSeasonName: a.best.season.name,
    profile: used === 'corrected' ? profile : null,
    inPalette: /Strong|Good/.test(a.primary.result.match),
    suggestedName: `Near ${a.closestOverall.ref.name}`,
  };
}

/** Downscale an uploaded image to a JPEG data URL (longest side <= 720 px), honouring EXIF rotation. */
export async function imageFileToDataUrl(file: File, max = 1280): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  } finally { URL.revokeObjectURL(url); }
}
