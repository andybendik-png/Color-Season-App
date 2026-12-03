/** Bridges the Catalogue to the existing colour analysis (kept apart from catalogue.ts so that file stays free of palette data). */
import { analyseHex, simpleVerdict } from '../engine/seasonalMatching';
import { colourWords } from '../engine/shopping';
import type { CatalogueAnalysis, CatalogueItem } from './catalogue';

/** Soft Summer score 0-100 = the analyser's similarity index to the Soft Summer palette. */
export function buildAnalysis(hex: string, now = Date.now()): CatalogueAnalysis {
  const a = analyseHex(hex), v = simpleVerdict(a);
  return {
    hex: hex.toUpperCase(), level: v.level, verdict: v.label, topSeason: a.primary.result.season.name, bestSeason: v.best,
    softSummerMatch: a.primary.result.match, softSummerScore: Math.max(0, Math.min(100, Math.round(a.primary.result.similarityIndex))), analysedAt: now,
  };
}

/** Fill a missing Soft Summer score from the colour. Never overwrites an existing score (e.g. one the bot sent). */
export const withScore = (i: CatalogueItem): CatalogueItem => (i.softSummerScore === undefined ? { ...i, softSummerScore: buildAnalysis(i.hex).softSummerScore } : i);

/** Colour words for shop searches. "muted" reads better as "dusty" on fashion sites, and shops list slate/indigo blues as "blue". */
export const searchColourPhrase = (hex: string) => colourWords(hex).replace('muted', 'dusty').replace('indigo', 'blue');
export const colourNameFor = (hex: string) => colourWords(hex);
